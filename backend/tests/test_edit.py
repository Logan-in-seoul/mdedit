import os

import pytest
from fastapi.testclient import TestClient

from app import edit
from app.fs import register_external
from app.main import app, set_config
from app.schema import AppConfig, RootConfig

RAW = (
    "---\ntitle: 시험\ntags: [a,  b]\n---\n\n# 제목\n\n"
    "* 별표 목록\n    * 네 칸 하위\n\n1) 괄호 번호\n\n"
    "| 이름   | 수 |\n|:--|--:|\n| 상자   | 81 |\n\n줄 끝 두 칸  \n다음 줄\n\n<!-- 주석 -->\n\n***\n끝"
)


@pytest.fixture
def vault(tmp_path):
    cfg = AppConfig(roots=[RootConfig(name="v", path=tmp_path)])
    set_config(cfg)
    return tmp_path


def src(client, path="v://a.md"):
    return client.get("/api/file/source", params={"path": path}).json().get("text", "a")


def put(client, start, end, base, new, path="v://a.md"):
    return client.put("/api/file/block", json={"path": path, "start": start, "end": end, "base": base, "new": new})


@pytest.mark.parametrize("eol", ["\n", "\r\n"])
def test_only_edited_line_changes_and_undo_is_byte_exact(vault, eol):
    raw = RAW.replace("\n", eol).encode()
    f = vault / "a.md"
    f.write_bytes(raw)
    c = TestClient(app)
    r = put(c, 15, 15, src(c), "| 상자   | 999 |")
    assert r.status_code == 200
    assert f.read_bytes() == raw.replace(b"81", b"999")
    u = c.post("/api/file/undo", json={"path": "v://a.md", "token": r.json()["undo"]})
    assert u.status_code == 200
    assert f.read_bytes() == raw


def test_every_line_round_trips(vault):
    """어느 줄을 고쳤다 되돌려 써도 원본과 바이트까지 같다."""
    f = vault / "a.md"
    cfg = AppConfig(roots=[RootConfig(name="v", path=vault)])
    for raw in (RAW, RAW + "\n", RAW.replace("\n", "\r\n"), "한 줄", "\n\n", "a\r\nb\nc\r\n"):
        f.write_bytes(raw.encode())
        lines = edit.read_source("v://a.md", cfg).split("\n")
        for i, line in enumerate(lines, 1):
            edit.replace_lines("v://a.md", i, i, "\n".join(lines), line + "가", cfg)
            assert f.read_bytes() != raw.encode()
            edit.replace_lines("v://a.md", i, i, edit.read_source("v://a.md", cfg), line or "나", cfg)
            if not line:
                f.write_bytes(raw.encode())
            assert f.read_bytes() == raw.encode()


def test_multiline_uses_file_eol_and_delete_removes_lines(vault):
    f = vault / "a.md"
    f.write_bytes(b"a\r\nb\r\nc\r\n")
    c = TestClient(app)
    put(c, 2, 2, src(c), "b1\nb2")
    assert f.read_bytes() == b"a\r\nb1\r\nb2\r\nc\r\n"
    put(c, 2, 3, src(c), "")
    assert f.read_bytes() == b"a\r\nc\r\n"


def after(vault, base, now, start, end, new="내 글"):
    """base를 보며 고치는 사이 파일이 now가 됐을 때의 응답과 파일."""
    f = vault / "a.md"
    f.write_text(now)
    r = put(TestClient(app), start, end, base, new)
    return r, f.read_text()


def test_conflict_keeps_file_and_shows_what_is_there(vault):
    now = "하나\n다른 이가 고침\n셋\n"
    r, text = after(vault, "하나\n둘\n셋\n", now, 2, 2)
    assert (r.status_code, text) == (409, now)
    d = r.json()["detail"]
    assert (d["start"], d["end"], d["source"]) == (2, 2, now)


def test_same_row_twice_follows_the_right_one(vault):
    """같은 행이 두 구역에 있고 위에 줄이 늘어, 옛 줄 번호에 다른 구역의 같은 행이 온다."""
    sec = "## {}\n\n| 항목 | 상태 |\n|---|---|\n| 확인 | 대기 |\n\n"
    base = sec.format("가") + sec.format("나")
    now = "새 줄\n" * 6 + base
    r, text = after(vault, base, now, 11, 11, "| 확인 | 완료 |")
    assert r.status_code == 200
    assert text == "새 줄\n" * 6 + sec.format("가") + sec.format("나").replace("대기", "완료")


def test_deleted_twin_is_not_replaced_by_the_other(vault):
    base = "가\n\n- 확인\n\n나\n\n- 확인\n\n다\n"
    now = "가\n\n- 확인\n\n나\n\n다\n"
    r, text = after(vault, base, now, 7, 7)
    assert (r.status_code, text) == (409, now)
    assert "start" not in r.json()["detail"]


def test_region_is_not_an_unrelated_paragraph(vault):
    """고치던 문단이 밀리고 바뀌었을 때, 옛 줄 번호의 다른 문단을 덮게 하지 않는다."""
    base = "글 하나\n\n글 둘\n"
    now = "새 머리\n\n중요한 다른 문단\n\n글 하나\n\n글 둘 바뀜\n"
    r, text = after(vault, base, now, 3, 3)
    assert (r.status_code, text) == (409, now)
    d = r.json()["detail"]
    assert now.split("\n")[d["start"] - 1:d["end"]] == ["글 둘 바뀜"]


def test_far_edit_does_not_block(vault):
    r, text = after(vault, "가\n\n나\n\n둘\n\n다\n\n라\n", "가 고침\n\n나\n\n둘\n\n다\n\n라 고침\n", 5, 5)
    assert (r.status_code, text) == (200, "가 고침\n\n나\n\n내 글\n\n다\n\n라 고침\n")


def test_line_added_right_below_is_asked(vault):
    now = "| 가 | 1 |\n| 나 | 2 |\n| 다 | 3 |\n"
    r, text = after(vault, "| 가 | 1 |\n| 나 | 2 |\n", now, 2, 2)
    assert (r.status_code, text) == (409, now)
    d = r.json()["detail"]
    assert (d["start"], d["end"]) == (2, 2)


@pytest.mark.parametrize("tail", ["", "## 끝\n\n마침\n"])
@pytest.mark.parametrize("line", ["| 확인 | 대기 |", "- 확인"])
def test_task_done_and_repeated_in_next_section(vault, line, tail):
    """고치던 할 일이 완료되고 다음 구역에 똑같은 할 일이 새로 생겨도 그쪽에 쓰지 않는다."""
    sec = "## {}\n\n| 항목 | 상태 |\n|---|---|\n{}\n\n" if line[0] == "|" else "## {}\n\n{}\n\n"
    base = sec.format("월", line) + tail
    now = sec.format("월", line + " 완료") + sec.format("화", line) + tail
    k = base.split("\n").index(line) + 1
    r, text = after(vault, base, now, k, k)
    assert (r.status_code, text) == (409, now)


def test_random_outside_edits_never_touch_other_lines(vault):
    """남이 아무 데나 고쳐도, 저장되면 고친 줄만 바뀌고 남의 글은 한 줄도 사라지지 않는다."""
    import random

    rnd = random.Random(1230)
    pool = ["- 확인", "| 확인 | 대기 |", "", "", "글", "## 구역"]
    saved = wrong = 0
    for _ in range(6000):
        base = [rnd.choice(pool) if rnd.random() < 0.8 else f"하나뿐 {n}" for n in range(rnd.randint(3, 14))]
        tags = list(range(len(base)))  # 줄의 정체. 남이 고친 뒤에도 따라간다
        now, ids = base[:], tags[:]
        for _ in range(rnd.randint(1, 3)):
            i = rnd.randrange(len(now) + 1)
            op = rnd.choice("idr")
            if op == "i" or i == len(now):
                now.insert(i, rnd.choice(pool)); ids.insert(i, -1)
            elif op == "d" and len(now) > 1:
                del now[i], ids[i]
            else:
                now[i] = rnd.choice(pool) + "!"; ids[i] = -1
        k = rnd.choice([i for i, x in enumerate(base) if x.strip()] or [0])
        try:
            at = edit._locate(base, now, k, k + 1)
        except edit.EditConflict:
            continue
        saved += 1
        assert now[at] == base[k]
        # 같은 줄을 뺐다가 바로 그 자리(앞뒤 줄도 그대로)에 도로 넣은 것은 안 바꾼 파일과 구별되지 않는다
        around = [-9, *ids, len(base)]
        put_back = around[at] in (k - 1, -9) and around[at + 2] == k + 1
        wrong += ids[at] != k and not put_back and now != base
    assert saved > 500
    assert wrong == 0


def test_undo_refused_after_other_change(vault):
    f = vault / "a.md"
    f.write_text("하나\n")
    c = TestClient(app)
    token = put(c, 1, 1, "하나\n", "1").json()["undo"]
    f.write_text("다른 이의 글\n")
    assert c.post("/api/file/undo", json={"path": "v://a.md", "token": token}).status_code == 409
    assert f.read_text() == "다른 이의 글\n"


def test_failed_write_restores_original(vault, monkeypatch):
    f = vault / "a.md"
    f.write_text("하나\n둘\n")
    real, calls = edit.backup.sync, []

    def boom(fd):
        if os.fstat(fd).st_ino == f.stat().st_ino:
            calls.append(fd)
            if len(calls) == 1:
                raise OSError("disk full")
        real(fd)

    monkeypatch.setattr(edit.backup, "sync", boom)
    with pytest.raises(OSError):
        put(TestClient(app), 1, 1, "하나\n둘\n", "아주 긴 글로 바꾼다")
    assert f.read_text() == "하나\n둘\n"


def test_refuses_outside_and_non_utf8_and_keeps_birthtime(vault, tmp_path_factory):
    c = TestClient(app)
    assert put(c, 1, 1, "a", "b", "v://../x.md").status_code == 404
    assert put(c, 1, 1, "a", "b", "ext:///etc/hosts.md").status_code == 404
    (vault / "a.md").write_bytes(b"\xff\xfe")
    assert put(c, 1, 1, "a", "b").status_code == 422
    (vault / "a.txt").write_text("a")
    assert put(c, 1, 1, "a", "b", "v://a.txt").status_code == 422
    out = tmp_path_factory.mktemp("out") / "o.md"
    out.write_text("a\n")
    inode = out.stat().st_ino
    assert put(c, 1, 1, "a\n", "b", register_external(out)).status_code == 200
    assert out.read_text() == "b\n"
    assert out.stat().st_ino == inode  # 같은 파일이라 만든 날과 태그가 남는다


def test_desktop_and_server_both_guard_host():
    import pathlib

    root = pathlib.Path(__file__).resolve().parents[2]
    for p in ("backend/app/__main__.py", "desktop/main.py"):
        src = (root / p).read_text(encoding="utf-8")
        assert src.index("guard_host(") < src.index("uvicorn.run(")


def test_two_writes_in_one_second_are_seen(vault):
    f = vault / "a.md"
    f.write_text("하나\n")
    os.utime(f, (1000, 1000.25))
    c = TestClient(app)
    shown = c.get("/api/file", params={"path": "v://a.md"}).json()["mtime"]
    f.write_text("둘\n")
    os.utime(f, (1000, 1000.75))
    assert c.get("/api/file/mtime", params={"path": "v://a.md"}).json()["mtime"] != shown


def test_saved_even_if_index_is_locked(vault, monkeypatch):
    """문서가 저장된 뒤 색인이 실패해도 저장했다고 답한다."""
    import sqlite3

    def locked(*_):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr("app.index.index_single", locked)
    f = vault / "a.md"
    f.write_text("하나\n")
    r = put(TestClient(app, raise_server_exceptions=False), 1, 1, "하나\n", "둘")
    assert (r.status_code, f.read_text()) == (200, "둘\n")
    assert r.json()["undo"]


def test_failed_index_leaves_old_search_rows(vault, tmp_path_factory, monkeypatch):
    """색인이 중간에 실패하면 옛 색인이 그대로 남는다."""
    import app.index as ix

    monkeypatch.setattr(ix, "_DB", ix._DB)  # 다른 시험의 색인을 돌려놓는다
    monkeypatch.setattr(ix, "_DB_PATH", ix._DB_PATH)
    ix.init_db(tmp_path_factory.mktemp("ix"))
    f = vault / "a.md"
    f.write_text("하나\n")
    cfg = AppConfig(roots=[RootConfig(name="v", path=vault)])
    ix.index_single("v://a.md", cfg)

    # 둘째 줄은 sqlite에 넣을 수 없는 글자라, 옛 줄을 지우고 첫 줄을 넣은 뒤에 실패한다
    monkeypatch.setattr(type(f), "read_text", lambda *_, **__: "둘\n\ud800\n")
    with pytest.raises(UnicodeEncodeError):
        ix.index_single("v://a.md", cfg)
    db = ix.get_db()
    assert not db.in_transaction
    assert db.execute("SELECT text FROM lines_fts WHERE path = 'v://a.md'").fetchall() == [("하나",)]


@pytest.mark.parametrize("head", ["title: [안 닫힘", "a: b: c", "날짜: 2026-13-45", "\t탭: 1"])
def test_broken_front_matter_still_opens_and_can_be_fixed(vault, head):
    f = vault / "a.md"
    f.write_text("첫 문단\n\n둘째\n")
    c = TestClient(app, raise_server_exceptions=False)
    broken = f"---\n{head}\n---"
    r = put(c, 1, 1, src(c), broken)
    assert (r.status_code, f.read_text()) == (200, broken + "\n\n둘째\n")
    seen = c.get("/api/file", params={"path": "v://a.md"})
    assert seen.status_code == 200
    assert (seen.json()["body"], seen.json()["body_offset"]) == (broken + "\n\n둘째", 0)
    assert put(c, 1, 3, src(c), "---\ntitle: 됨\n---").json()["file"]["frontmatter"] == {"title": "됨"}
