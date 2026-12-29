from __future__ import annotations

import fnmatch
import math
import re
import threading
from pathlib import Path

import frontmatter

from app.schema import AppConfig, FileContent, FileNode, ReadingStats, RootConfig


class FileNotFoundInVault(FileNotFoundError):
    pass


_VIRTUAL_RE = re.compile(r"^(?P<root>[a-zA-Z0-9_-]+)://(?P<rel>.*)$")


def resolve_virtual_path(virtual: str, config: AppConfig) -> Path:
    m = _VIRTUAL_RE.match(virtual)
    if not m:
        raise FileNotFoundInVault(f"invalid virtual path: {virtual}")
    root_name = m.group("root")
    rel = m.group("rel")
    root = next((r for r in config.roots if r.name == root_name), None)
    if root is None:
        raise FileNotFoundInVault(f"unknown root: {root_name}")
    candidate = (root.path / rel).resolve()
    try:
        candidate.relative_to(root.path.resolve())
    except ValueError as exc:
        raise FileNotFoundInVault(f"path escapes root: {virtual}") from exc
    return candidate


def to_virtual_path(abs_path: str | Path, config: AppConfig) -> str:
    """절대 파일시스템 경로를 가상 경로(root://rel/path.md)로 변환한다.

    config roots와 대조해 가장 깊게 매치되는 루트(최장 prefix)를 고른다.
    roots 밖이거나, .md가 아니거나, 존재하지 않으면 FileNotFoundInVault.
    """
    p = Path(abs_path).expanduser()
    if not p.is_absolute():
        raise FileNotFoundInVault(f"not an absolute path: {abs_path}")
    p = p.resolve()
    if p.suffix.lower() != ".md":
        raise FileNotFoundInVault(f"not a markdown file: {abs_path}")
    if not p.is_file():
        raise FileNotFoundInVault(f"file not found: {abs_path}")

    best: tuple[int, RootConfig, str] | None = None
    for root in config.roots:
        root_path = root.path.resolve()
        try:
            rel = p.relative_to(root_path)
        except ValueError:
            continue
        depth = len(root_path.parts)
        if best is None or depth > best[0]:
            best = (depth, root, rel.as_posix())
    if best is None:
        raise FileNotFoundInVault(f"path is outside all configured roots: {p}")
    return f"{best[1].name}://{best[2]}"


# ============ vault 밖 임시 열기 (ext://) ============
# /api/open이 등록한 절대경로만 읽기를 허용한다 (임의 파일 노출 방지).
# 인메모리·휘발성 — 인덱스/검색/백링크 대상이 아니며 재시작 시 사라진다.
_EXTERNAL_FILES: set[str] = set()
_EXTERNAL_LOCK = threading.Lock()

EXTERNAL_SCHEME = "ext://"


def register_external(abs_path: str | Path) -> str:
    """roots 밖 .md를 임시 열람 대상으로 등록하고 ext:// 가상 경로를 반환한다."""
    p = Path(abs_path).expanduser()
    if not p.is_absolute():
        raise FileNotFoundInVault(f"not an absolute path: {abs_path}")
    p = p.resolve()
    if p.suffix.lower() != ".md":
        raise FileNotFoundInVault(f"not a markdown file: {abs_path}")
    if not p.is_file():
        raise FileNotFoundInVault(f"file not found: {abs_path}")
    with _EXTERNAL_LOCK:
        _EXTERNAL_FILES.add(str(p))
    return f"{EXTERNAL_SCHEME}{p}"


def resolve_external(virtual: str) -> Path:
    """ext:// 가상 경로를 절대경로로 변환한다. 등록된 경로만 허용."""
    abs_str = virtual[len(EXTERNAL_SCHEME):]
    with _EXTERNAL_LOCK:
        allowed = abs_str in _EXTERNAL_FILES
    if not allowed:
        raise FileNotFoundInVault(f"external file not registered: {virtual}")
    p = Path(abs_str)
    if not p.is_file():
        raise FileNotFoundInVault(f"file not found: {virtual}")
    return p


# ============ 문서 안 그림 (v0.11) ============
# 문서가 `![](workflows/fig1.png)`처럼 상대 경로로 거는 그림을 내려준다. 전에는 이 주소가
# SPA 폴백으로 index.html을 받아 그림 자리가 빈 칸이 됐다. 그림과 미디어 확장자만 허용하고,
# 루트 안이거나 ext://로 연 문서와 같은 폴더(그 아래)에 있는 파일만 내준다.
ASSET_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".pdf": "application/pdf",
}


def _within_roots(p: Path, config: AppConfig) -> bool:
    for root in config.roots:
        try:
            p.relative_to(root.path.resolve())
            return True
        except ValueError:
            continue
    return False


def _within_external_dirs(p: Path) -> bool:
    with _EXTERNAL_LOCK:
        dirs = [Path(f).parent for f in _EXTERNAL_FILES]
    for d in dirs:
        try:
            p.relative_to(d.resolve())
            return True
        except ValueError:
            continue
    return False


def resolve_asset(virtual: str | None, abs_path: str | None, config: AppConfig) -> tuple[Path, str]:
    """그림 파일의 실제 경로와 MIME 형식을 돌려준다. 허용 밖이면 FileNotFoundInVault."""
    if virtual:
        if virtual.startswith(EXTERNAL_SCHEME):
            candidate = Path(virtual[len(EXTERNAL_SCHEME):])
        else:
            candidate = resolve_virtual_path(virtual, config)
    elif abs_path:
        candidate = Path(abs_path).expanduser()
    else:
        raise FileNotFoundInVault("asset path missing")
    if not candidate.is_absolute():
        raise FileNotFoundInVault(f"not an absolute path: {candidate}")
    try:
        p = candidate.resolve()
    except (OSError, ValueError) as exc:
        raise FileNotFoundInVault(f"bad asset path: {candidate}") from exc
    mime = ASSET_TYPES.get(p.suffix.lower())
    if mime is None:
        raise FileNotFoundInVault(f"not a media file: {p.name}")
    if not (_within_roots(p, config) or _within_external_dirs(p)):
        raise FileNotFoundInVault(f"asset outside roots: {p}")
    if not p.is_file():
        raise FileNotFoundInVault(f"file not found: {p}")
    return p, mime


def _extract_title(body: str) -> str | None:
    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("# "):
            return stripped[2:].strip() or None
    return None


_CJK_RE = re.compile(
    "[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]"
)
_CODE_FENCE_RE = re.compile(r"^(```|~~~).*?^\1[ \t]*$", re.DOTALL | re.MULTILINE)
_WORD_RE = re.compile(r"[^\W_]+")
_CJK_CPM = 500  # 분당 CJK 글자 수
_WORDS_PER_MIN = 230  # 분당 단어 수


def compute_reading_stats(body: str) -> ReadingStats:
    """CJK는 글자 수, 그 외는 단어 수로 센다. 코드 펜스는 제외."""
    text = _CODE_FENCE_RE.sub(" ", body)
    characters = len(_CJK_RE.findall(text))
    words = len(_WORD_RE.findall(_CJK_RE.sub(" ", text)))
    if characters == 0 and words == 0:
        return ReadingStats(words=0, characters=0, minutes=0)
    minutes = max(1, math.ceil(characters / _CJK_CPM + words / _WORDS_PER_MIN))
    return ReadingStats(words=words, characters=characters, minutes=minutes)


def body_offset(raw: str, body: str) -> int:
    """본문 첫 줄 앞에 있는 원본 줄 수. frontmatter 라이브러리는 본문 앞뒤 공백을 떼고 준다."""
    end = len(raw.rstrip())
    start = end - len(body)
    if start < 0 or raw[start:end] != body:
        return 0
    return raw.count("\n", 0, start)


def read_file(virtual: str, config: AppConfig) -> FileContent:
    if virtual.startswith(EXTERNAL_SCHEME):
        path = resolve_external(virtual)
    else:
        path = resolve_virtual_path(virtual, config)
    if not path.is_file():
        raise FileNotFoundInVault(f"file not found: {virtual}")
    # 읽기 전에 시각을 본다. 읽은 뒤에 보면 그 사이 쓰인 글을 놓치고도 새 판으로 안다.
    stat = path.stat()
    raw = path.read_text(encoding="utf-8")
    try:
        post = frontmatter.loads(raw)
        fm = dict(post.metadata) if post.metadata else None
        body = post.content
    except Exception:
        # 앞머리가 깨진 문서(따옴표가 안 닫힘, 없는 날짜). 열어야 고칠 수 있으므로 통째로 본문으로 보인다.
        fm, body = None, raw.strip()
    return FileContent(
        path=virtual,
        title=_extract_title(body),
        frontmatter=fm,
        body=body,
        mtime=stat.st_mtime,
        size=stat.st_size,
        reading=compute_reading_stats(body),
        body_offset=body_offset(raw, body),
    )


def file_mtime(virtual: str, config: AppConfig) -> float:
    """본문을 읽지 않고 수정 시각만 본다. 열린 문서의 자동 갱신 확인용."""
    if virtual.startswith(EXTERNAL_SCHEME):
        path = resolve_external(virtual)
    else:
        path = resolve_virtual_path(virtual, config)
    if not path.is_file():
        raise FileNotFoundInVault(f"file not found: {virtual}")
    return path.stat().st_mtime


def _is_excluded(name: str, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatch(name, pat) for pat in patterns)


def _walk(root: RootConfig, current: Path, exclude: list[str]) -> list[FileNode]:
    nodes: list[FileNode] = []
    try:
        entries = sorted(current.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
    except PermissionError:
        return []

    for entry in entries:
        if _is_excluded(entry.name, exclude):
            continue
        rel = entry.relative_to(root.path).as_posix()
        virtual = f"{root.name}://{rel}"
        if entry.is_dir():
            children = _walk(root, entry, exclude)
            if not children:
                continue  # skip empty dirs
            nodes.append(FileNode(name=entry.name, path=virtual, kind="dir", children=children))
        elif entry.is_file() and entry.suffix.lower() == ".md":
            nodes.append(FileNode(name=entry.name, path=virtual, kind="file"))
    return nodes


def collect_flat(config: AppConfig, limit: int = 500) -> list["FileEntry"]:
    from app.schema import FileEntry

    entries: list[FileEntry] = []
    for root in config.roots:
        _collect_files(root, root.path, config.exclude, entries)
    entries.sort(key=lambda e: e.mtime, reverse=True)
    if limit > 0:
        entries = entries[:limit]
    return entries


def _collect_files(
    root: "RootConfig",
    current: Path,
    exclude: list[str],
    out: list,
) -> None:
    from app.schema import FileEntry

    try:
        entries = current.iterdir()
    except (PermissionError, OSError):
        return

    for entry in entries:
        if _is_excluded(entry.name, exclude):
            continue
        try:
            if entry.is_symlink():
                continue
            if entry.is_dir():
                _collect_files(root, entry, exclude, out)
            elif entry.is_file() and entry.suffix.lower() == ".md":
                rel = entry.relative_to(root.path).as_posix()
                virtual = f"{root.name}://{rel}"
                stat = entry.stat()
                out.append(
                    FileEntry(
                        path=virtual,
                        name=entry.name,
                        mtime=int(stat.st_mtime),
                        size=stat.st_size,
                        title=None,
                    )
                )
        except (PermissionError, OSError):
            continue


def find_backlinks(target: str, config: AppConfig, limit: int = 200) -> list:
    """Return notes whose body references the target virtual path.

    Matches three patterns inside note bodies:
    - wiki style: [[root://rel/path.md]] or [[rel/path.md]] or [[basename]]
    - markdown link: ](root://rel/path.md) or ](rel/path.md)
    - bare substring: rel/path.md or basename.md

    Always excludes the target itself from results.
    """
    from app.schema import FileEntry

    m = _VIRTUAL_RE.match(target)
    if not m:
        return []
    rel = m.group("rel")
    basename = Path(rel).name
    stem = Path(rel).stem

    needles: list[str] = []
    if rel:
        needles.append(target)  # full virtual path
        needles.append(rel)  # rel path
    if basename and basename not in needles:
        needles.append(basename)
    if stem and stem != basename and stem not in needles:
        needles.append(stem)
    needles = [n for n in needles if n]

    results: list[FileEntry] = []
    for root in config.roots:
        for entry in _iter_md_files(root, root.path, config.exclude):
            virtual = f"{root.name}://{entry.relative_to(root.path).as_posix()}"
            if virtual == target:
                continue
            try:
                text = entry.read_text(encoding="utf-8", errors="ignore")
            except (PermissionError, OSError):
                continue
            if not any(n in text for n in needles):
                continue
            stat = entry.stat()
            results.append(
                FileEntry(
                    path=virtual,
                    name=entry.name,
                    mtime=int(stat.st_mtime),
                    size=stat.st_size,
                    title=_extract_title(text),
                )
            )
    results.sort(key=lambda e: e.mtime, reverse=True)
    if limit > 0:
        results = results[:limit]
    return results


def _iter_md_files(root: RootConfig, current: Path, exclude: list[str]):
    try:
        entries = current.iterdir()
    except (PermissionError, OSError):
        return
    for entry in entries:
        if _is_excluded(entry.name, exclude):
            continue
        try:
            if entry.is_symlink():
                continue
            if entry.is_dir():
                yield from _iter_md_files(root, entry, exclude)
            elif entry.is_file() and entry.suffix.lower() == ".md":
                yield entry
        except (PermissionError, OSError):
            continue


def build_tree(config: AppConfig) -> list[FileNode]:
    tree: list[FileNode] = []
    for root in config.roots:
        children = _walk(root, root.path, config.exclude)
        tree.append(
            FileNode(name=root.name, path=f"{root.name}://", kind="dir", children=children)
        )
    return tree
