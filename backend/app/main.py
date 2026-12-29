import logging
import threading
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from app.fs import (
    FileNotFoundInVault, build_tree, collect_flat, file_mtime, find_backlinks, read_file,
    register_external, resolve_asset, resolve_virtual_path, to_virtual_path,
)
from app.schema import (
    AppConfig, BlockEdit, BlockResponse, EditResponse, EmbedResponse, FileContent, FileEntry, FileNode,
    GraphResponse, OpenRequest, SearchResponse, SourceResponse, TagEntry, UndoRequest,
)
import app.index as fts_index
from app import edit
from app import star_policy
from app.wikilinks import resolve_title
from app.graph import build_graph
from app.blocks import extract_blocks

app = FastAPI(title="mdedit", version="0.11.1")
app.add_middleware(GZipMiddleware, minimum_size=1024)


def guard_host(host: str) -> None:
    """DNS 리바인딩 방어. 로컬 파일 서버라 인증이 없으므로, 악성 웹페이지가 자기 도메인을
    127.0.0.1로 돌려 파일을 읽거나 고치는 경로를 Host 검증으로 막는다.
    서버를 띄우는 곳(app.__main__, desktop/main.py)이 모두 부른다. (2026-07-02 보안감사)"""
    import socket

    from starlette.middleware.trustedhost import TrustedHostMiddleware

    allowed = {"localhost", "127.0.0.1", "::1", "testserver"}
    if host in ("0.0.0.0", "::", ""):
        allowed.add(socket.gethostname())  # 광범위 바인딩: LAN 접근 호스트명만 추가 허용
    else:
        allowed.add(host)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=sorted(allowed))

_config: AppConfig | None = None


def set_config(config: AppConfig) -> None:
    global _config
    _config = config
    _flat_cache["at"] = 0.0  # 설정이 바뀌면 목록 캐시를 버린다


def get_config() -> AppConfig:
    if _config is None:
        raise HTTPException(status_code=503, detail="config not loaded")
    return _config


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/tree", response_model=list[FileNode])
def tree() -> list[FileNode]:
    return build_tree(get_config())


@app.get("/api/file", response_model=FileContent)
def file(path: str = Query(...)) -> FileContent:
    try:
        return read_file(path, get_config())
    except FileNotFoundInVault as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _edit_errors(run):
    try:
        return run()
    except FileNotFoundInVault as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except edit.EditConflict as exc:
        detail: dict = {"message": str(exc)}
        if exc.now is not None:
            detail["source"] = "\n".join(exc.now)
            if exc.region:
                detail["start"], detail["end"] = exc.region[0] + 1, exc.region[1]
        raise HTTPException(status_code=409, detail=detail) from exc
    except edit.EditRefused as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="이 파일에는 쓸 수 없습니다") from exc


def _after_edit(path: str, token: str) -> EditResponse:
    # 검색이 옛 글을 돌려주지 않게 바로 다시 색인한다. 색인이 아직 없거나 밖의 문서면 건너뛴다.
    if not path.startswith("ext://"):
        try:
            fts_index.index_single(path, get_config())
        except Exception as exc:
            # 문서는 이미 저장됐다. 색인이 잠겼거나 깨졌다고 저장 실패로 알리면 안 된다.
            logging.getLogger("mdedit.index").warning("색인하지 못했습니다: %s — %s", path, exc)
    return EditResponse(file=read_file(path, get_config()), undo=token)


@app.get("/api/file/source", response_model=SourceResponse)
def file_source(path: str = Query(...)) -> SourceResponse:
    return SourceResponse(path=path, text=_edit_errors(lambda: edit.read_source(path, get_config())))


@app.put("/api/file/block", response_model=EditResponse)
def file_block(req: BlockEdit) -> EditResponse:
    """줄 범위 하나만 바꿔 쓴다. 나머지 바이트는 그대로 둔다. 자리가 확실하지 않으면 409."""
    token = _edit_errors(
        lambda: edit.replace_lines(req.path, req.start, req.end, req.base, req.new, get_config())
    )
    return _after_edit(req.path, token)


@app.post("/api/file/undo", response_model=EditResponse)
def file_undo(req: UndoRequest) -> EditResponse:
    token = _edit_errors(lambda: edit.undo(req.path, req.token, get_config()))
    return _after_edit(req.path, token)


# SVG는 같은 출처에서 열리면 스크립트를 돌릴 수 있다. 그림으로만 쓰이게 스크립트를 막는다.
_ASSET_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
}


@app.get("/api/asset")
def asset(path: str | None = Query(None), abs: str | None = Query(None)) -> FileResponse:
    """문서 안 그림 파일. 상대 경로 그림은 프런트가 문서 위치로 풀어 path로 보낸다."""
    try:
        p, mime = resolve_asset(path, abs, get_config())
    except FileNotFoundInVault as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(p, media_type=mime, headers=_ASSET_HEADERS)


@app.get("/api/file/mtime")
def file_mtime_endpoint(path: str = Query(...)) -> dict[str, float]:
    try:
        return {"mtime": file_mtime(path, get_config())}
    except FileNotFoundInVault as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# 홈 전체를 훑어 12초쯤 걸린다(2026-11-04, 1,000개). 화면 두 곳과 창 복귀 때마다 부르면
# 요청이 쌓여 색인과 겹칠 때 끝나지 않았다. 한 번 훑은 결과를 잠시 나눠 쓰고, 동시에 온
# 요청은 같은 스캔을 기다린다.
_FLAT_TTL = 60.0
_flat_lock = threading.Lock()
_flat_cache: dict = {"at": 0.0, "limit": 0, "rows": []}


def _flat_cached(limit: int) -> list[FileEntry]:
    import time as _time
    with _flat_lock:
        c = _flat_cache
        fresh = _time.monotonic() - c["at"] < _FLAT_TTL
        if not (fresh and (c["limit"] <= 0 or (0 < limit <= c["limit"]))):
            c["rows"] = collect_flat(get_config(), limit=limit)
            c["limit"] = limit
            c["at"] = _time.monotonic()
        rows = c["rows"]
    return rows[:limit] if limit > 0 else rows


@app.get("/api/files/flat", response_model=list[FileEntry])
def files_flat(limit: int = 500) -> list[FileEntry]:
    return _flat_cached(limit)


@app.get("/api/files/library", response_model=list[FileEntry])
def files_library(types: str = Query("작전서,대본,조사,학습")) -> list[FileEntry]:
    """자료함: frontmatter type, 없으면 이름 규칙으로 고른 파일. 디스크에서 지워진 것은 뺀다."""
    try:
        rows = fts_index.list_files_by_types(types.split(","))
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    cfg = get_config()
    roots = {r.name: Path(r.path) for r in cfg.roots}
    out: list[FileEntry] = []
    for r in rows:
        root_name, rel = r["path"].split("://", 1)
        base = roots.get(root_name)
        if base is None or not (base / rel).is_file():
            continue
        out.append(FileEntry(**r))
    return out


@app.put("/api/index/file")
def index_file(path: str = Query(...)) -> dict:
    """파일 하나를 다시 색인한다. 새로 쓰거나 frontmatter 를 바꾼 직후 부른다."""
    try:
        ok = fts_index.index_single(path, get_config())
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    if not ok:
        raise HTTPException(status_code=404, detail=f"not a markdown file: {path}")
    return {"ok": True, "path": path}


@app.get("/api/backlinks", response_model=list[FileEntry])
def backlinks(path: str = Query(...), limit: int = 200) -> list[FileEntry]:
    return find_backlinks(path, get_config(), limit=limit)


@app.get("/api/search", response_model=SearchResponse)
def search(
    q: str = Query(""),
    tag: str | None = Query(None),
    path: str | None = Query(None),
    type: str | None = Query(None),
    limit: int = Query(200, ge=1, le=1000),
    regex: bool = Query(False),
) -> SearchResponse:
    try:
        return fts_index.search(
            get_config(),
            query=q,
            max_hits=limit,
            tag=tag or None,
            path_filter=path or None,
            type_filter=type or None,
            regex=regex,
        )
    except fts_index.RegexSearchError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except fts_index.regex_worker.RegexWorkerError:
        raise HTTPException(status_code=503, detail="regex search unavailable")
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")


@app.get("/api/tags", response_model=list[TagEntry])
def tags(limit: int = Query(500)) -> list[TagEntry]:
    try:
        return fts_index.get_tags(limit=limit)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")


def _star_actor(request: Request) -> str:
    """브라우저(앱 창 포함)가 보낸 요청이면 ui, curl 과 스크립트면 agent."""
    headers = request.headers
    return "ui" if headers.get("sec-fetch-site") or headers.get("origin") else "agent"


def _read_text(path: str) -> str | None:
    """frontmatter 를 포함한 원문. 못 읽으면 None."""
    try:
        return resolve_virtual_path(path, get_config()).read_text(encoding="utf-8")
    except (FileNotFoundInVault, OSError, UnicodeError):
        return None


@app.get("/api/starred")
def starred_list() -> dict:
    """별표 경로 목록 (최근 별표 순). files는 고정 섹션 렌더용 메타데이터 동봉.

    일정이 지난 스크립트 별표는 이때 떼고, 최근 30일 안에 뗀 것은 expired 로 돌려준다.
    PUT 으로 다시 걸면 되돌아온다.
    """
    try:
        until = fts_index.sweep_starred(_read_text)
        return {
            "paths": fts_index.list_starred(),
            "files": [{**f, "until": until.get(f["path"])} for f in fts_index.list_starred_files()],
            "expired": fts_index.list_expired_files(),
        }
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")


@app.put("/api/starred")
def starred_add(request: Request, path: str = Query(...)) -> dict:
    by = _star_actor(request)
    try:
        # 별표는 보통 파일을 막 쓴 직후에 건다. 새 파일이거나 frontmatter type 이
        # 바뀌었을 수 있으니 먼저 단건 색인해 자료함에도 바로 보이게 한다.
        on_disk = fts_index.index_single(path, get_config())
        if by == "agent" and on_disk:
            reason = star_policy.reject_reason(path.split("://", 1)[-1], _read_text(path) or "")
            if reason:
                fts_index.log_event(path, "reject", by)
                raise HTTPException(status_code=422, detail=reason)
        ok = fts_index.star(path, by)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    if not ok:
        raise HTTPException(status_code=404, detail=f"file not indexed: {path}")
    return {"ok": True, "path": path}


@app.delete("/api/starred")
def starred_remove(request: Request, path: str = Query(...)) -> dict:
    try:
        fts_index.unstar(path, _star_actor(request))
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    return {"ok": True, "path": path}


@app.post("/api/usage")
def usage(path: str = Query(...), src: str = Query(..., pattern="^(pinned|library|all|search|switcher)$")) -> dict:
    """화면에서 문서를 어디를 눌러 열었는지. 서버 로그에는 시각과 경로 구분이 없다."""
    try:
        fts_index.log_usage(path, src)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    return {"ok": True}


@app.get("/api/index/refresh")
def index_refresh() -> dict:
    try:
        stats = fts_index.refresh(get_config())
        return {"ok": True, **stats}
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")


@app.get("/api/resolve")
def resolve(title: str = Query(...)) -> dict:
    """[[파일명]] 링크를 가상 경로로 변환한다.

    Returns:
        {"path": "root://rel/path.md"}  — 찾은 경우
        {"path": null}                  — 찾지 못한 경우
    """
    try:
        path = resolve_title(title)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    return {"path": path}


@app.get("/api/activity")
def activity(days: int = Query(14, ge=1, le=90), limit: int = Query(300, ge=1, le=1000)) -> dict:
    """최근 변경 파일 피드 (mtime 역순) — 에이전트 활동 가시화 (v0.8).

    created_same_day: 파일 생성일(birthtime)이 마지막 수정일과 같은 날이면 True
    (그 날 새로 만들어진 파일로 표시). birthtime 미지원 플랫폼은 False.
    """
    import datetime as _dt
    import time as _time

    try:
        db = fts_index.get_db()
    except RuntimeError:
        raise HTTPException(status_code=503, detail="index not ready")
    cutoff = int(_time.time()) - days * 86400
    rows = db.execute(
        "SELECT path, name, mtime, title FROM files WHERE mtime >= ? ORDER BY mtime DESC LIMIT ?",
        (cutoff, limit),
    ).fetchall()

    cfg = get_config()
    entries = []
    for path, name, mtime, title in rows:
        created_same_day = False
        try:
            abs_path = resolve_virtual_path(path, cfg)
            btime = getattr(abs_path.stat(), "st_birthtime", None)
            if btime is not None:
                created_same_day = (
                    _dt.date.fromtimestamp(btime) == _dt.date.fromtimestamp(mtime)
                )
        except (FileNotFoundInVault, OSError):
            continue
        entries.append(
            {
                "path": path,
                "name": name,
                "title": title,
                "mtime": mtime,
                "created_same_day": created_same_day,
            }
        )
    return {"days": days, "entries": entries}


@app.get("/api/update-check")
def update_check() -> dict:
    """GitHub 최신 릴리스와 현재 버전 비교. 오프라인이면 조용히 false."""
    from app import update

    return update.check(app.version)


@app.get("/api/config")
def config() -> dict:
    cfg = get_config()
    return {
        "roots": [{"name": r.name} for r in cfg.roots],
        "server": {"host": cfg.server.host, "port": cfg.server.port},
    }


# 데스크톱 앱(Finder .md 더블클릭)에서 전달된 "열기 대기" 경로.
# POST /api/open이 채우고, GET /api/open/pending이 반환하며 비운다.
_pending_open: str | None = None
_pending_open_lock = threading.Lock()


@app.post("/api/open")
def open_file(req: OpenRequest) -> dict:
    """절대 경로를 가상 경로로 변환해 pending open으로 저장한다.

    roots 밖 .md는 ext:// 임시 열람으로 등록한다 (v0.7).
    """
    try:
        virtual = to_virtual_path(req.abs_path, get_config())
    except FileNotFoundInVault:
        try:
            virtual = register_external(req.abs_path)
        except FileNotFoundInVault as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
    global _pending_open
    with _pending_open_lock:
        _pending_open = virtual
    return {"path": virtual}


@app.get("/api/open/pending")
def open_pending() -> dict:
    """pending open 경로를 반환하고 비운다 (프론트엔드 폴링용)."""
    global _pending_open
    with _pending_open_lock:
        virtual, _pending_open = _pending_open, None
    return {"path": virtual}


def _read_file_content(path: str) -> FileContent | None:
    """가상 경로를 FileContent로 읽어 반환한다. 없으면 None."""
    try:
        return read_file(path, get_config())
    except (FileNotFoundInVault, HTTPException):
        return None


@app.get("/api/graph", response_model=GraphResponse)
def get_graph(path: str, depth: int = 1):
    conn = fts_index.get_conn()
    return build_graph(conn, path, depth)


@app.get("/api/embed", response_model=EmbedResponse)
def get_embed(path: str):
    content = _read_file_content(path)
    if content is None:
        raise HTTPException(status_code=404, detail="not found")
    return EmbedResponse(path=path, title=content.title, body=content.body)


@app.get("/api/block", response_model=BlockResponse)
def get_block(path: str, block_id: str):
    content = _read_file_content(path)
    if content is None:
        raise HTTPException(status_code=404, detail="not found")
    blocks = extract_blocks(content.body)
    if block_id not in blocks:
        raise HTTPException(status_code=404, detail="block not found")
    return BlockResponse(path=path, block_id=block_id, content=blocks[block_id])


_STATIC_DIR = Path(__file__).parent / "static"


def mount_static(target: FastAPI, static_dir: Path) -> None:
    """빌드된 프런트엔드를 서빙한다. assets 외 정적 파일(fonts 등)도 직접 내려준다."""
    root = static_dir.resolve()
    target.mount("/assets", StaticFiles(directory=static_dir / "assets"), name="assets")

    @target.get("/{full_path:path}")
    def spa_fallback(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404)
        if full_path:
            # NUL 바이트(`/x%00y`)나 너무 긴 경로는 resolve/is_file이 ValueError/OSError를
            # 던진다 — 500 대신 "그런 파일 없음"으로 보고 index.html로 넘긴다.
            try:
                candidate = (root / full_path).resolve()
                found = candidate.is_file() and candidate.is_relative_to(root)
            except (ValueError, OSError):
                found = False
            if found:
                return FileResponse(candidate)
        index = root / "index.html"
        if not index.is_file():
            raise HTTPException(status_code=404)
        # index.html은 해시 없는 유일한 진입점이다. 캐시 지시가 없으면 브라우저가 옛 것을
        # 들고 있다가 새 빌드를 안 읽는다 — 매번 ETag로 재검증하게 한다.
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


if _STATIC_DIR.is_dir():
    mount_static(app, _STATIC_DIR)
