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


def put(client, start, end, old, new, path="v://a.md"):
    return client.put("/api/file/block", json={"path": path, "start": start, "end": end, "old": old, "new": new})


@pytest.mark.parametrize("eol", ["\n", "\r\n"])
def test_only_edited_line_changes_and_undo_is_byte_exact(vault, eol):
    raw = RAW.replace("\n", eol).encode()
    f = vault / "a.md"
    f.write_bytes(raw)
    c = TestClient(app)
    r = put(c, 15, 15, "| 상자   | 81 |", "| 상자   | 999 |")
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
            edit.replace_lines("v://a.md", i, i, line, line + "가", cfg)
            assert f.read_bytes() != raw.encode()
            edit.replace_lines("v://a.md", i, i, line + "가", line or "나", cfg)
            if not line:
                f.write_bytes(raw.encode())
            assert f.read_bytes() == raw.encode()


def test_multiline_uses_file_eol_and_delete_removes_lines(vault):
    f = vault / "a.md"
    f.write_bytes(b"a\r\nb\r\nc\r\n")
    c = TestClient(app)
    put(c, 2, 2, "b", "b1\nb2")
    assert f.read_bytes() == b"a\r\nb1\r\nb2\r\nc\r\n"
    put(c, 2, 3, "b1\nb2", "")
    assert f.read_bytes() == b"a\r\nc\r\n"


def test_conflict_keeps_file(vault):
    f = vault / "a.md"
    f.write_text("하나\n다른 이가 고침\n셋\n")
    before = f.read_bytes()
    r = put(TestClient(app), 2, 2, "둘", "내 글")
    assert r.status_code == 409
    assert f.read_bytes() == before


def test_follows_shifted_block_only_when_unique(vault):
    f = vault / "a.md"
    c = TestClient(app)
    f.write_text("새 줄\n\n하나\n둘\n")
    assert put(c, 2, 2, "둘", "2").status_code == 200
    assert f.read_text() == "새 줄\n\n하나\n2\n"
    f.write_text("새 줄\n둘\n가\n둘\n")
    assert put(c, 1, 1, "둘", "2").status_code == 409


def test_undo_refused_after_other_change(vault):
    f = vault / "a.md"
    f.write_text("하나\n")
    c = TestClient(app)
    token = put(c, 1, 1, "하나", "1").json()["undo"]
    f.write_text("다른 이의 글\n")
    assert c.post("/api/file/undo", json={"path": "v://a.md", "token": token}).status_code == 409
    assert f.read_text() == "다른 이의 글\n"


def test_failed_write_restores_original(vault, monkeypatch):
    f = vault / "a.md"
    f.write_text("하나\n둘\n")
    real, calls = os.fsync, []

    def boom(fd):
        calls.append(fd)
        if len(calls) == 1:
            raise OSError("disk full")
        real(fd)

    monkeypatch.setattr(edit.os, "fsync", boom)
    with pytest.raises(OSError):
        put(TestClient(app), 1, 1, "하나", "아주 긴 글로 바꾼다")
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
    assert put(c, 1, 1, "a", "b", register_external(out)).status_code == 200
    assert out.read_text() == "b\n"
    assert out.stat().st_ino == inode  # 같은 파일이라 만든 날과 태그가 남는다


def test_desktop_and_server_both_guard_host():
    import pathlib

    root = pathlib.Path(__file__).resolve().parents[2]
    for p in ("backend/app/__main__.py", "desktop/main.py"):
        src = (root / p).read_text(encoding="utf-8")
        assert src.index("guard_host(") < src.index("uvicorn.run(")
