"""저장하기 직전의 원본 남기기."""
import os
import stat

import pytest
from fastapi.testclient import TestClient

from app import backup, edit
from app.config import state_dir
from app.main import app, set_config
from app.schema import AppConfig, RootConfig


@pytest.fixture
def doc(tmp_path):
    set_config(AppConfig(roots=[RootConfig(name="v", path=tmp_path)]))
    f = tmp_path / "할일.md"
    f.write_bytes("하나\r\n둘\n".encode())
    return f


def save(doc, new="고침"):
    base = edit.read_source(f"v://{doc.name}", AppConfig(roots=[RootConfig(name="v", path=doc.parent)]))
    return TestClient(app).put(
        "/api/file/block", json={"path": f"v://{doc.name}", "start": 1, "end": 1, "base": base, "new": new}
    )


def kept(doc):
    return sorted(backup.folder(doc).glob("*.md"))


def test_original_is_kept_under_the_same_path(doc):
    raw = doc.read_bytes()
    assert save(doc).status_code == 200
    [one] = kept(doc)
    assert one.read_bytes() == raw
    assert str(one).startswith(str(state_dir() / "backups")) and str(doc.resolve()) in str(one)
    assert stat.S_IMODE(one.stat().st_mode) == 0o600


def test_original_survives_a_cut_in_the_middle_of_writing(doc, monkeypatch):
    """쓰는 중에 끊기면 새 글과 옛 글이 섞인다. 그때도 원본은 남아 있다."""
    raw = doc.read_bytes()

    def cut(p, data):
        with open(p, "r+b") as f:
            f.write(data[: len(data) // 2])
        raise KeyboardInterrupt

    monkeypatch.setattr(edit, "_overwrite", cut)
    cfg = AppConfig(roots=[RootConfig(name="v", path=doc.parent)])
    with pytest.raises(KeyboardInterrupt):
        edit.replace_lines("v://할일.md", 1, 1, edit.read_source("v://할일.md", cfg), "아주 긴 새 글", cfg)
    assert doc.read_bytes() != raw
    assert kept(doc)[-1].read_bytes() == raw


def test_not_saved_when_original_cannot_be_kept(doc, monkeypatch):
    raw = doc.read_bytes()

    def full(*_):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(backup, "keep", full)
    r = save(doc)
    assert r.status_code == 422 and "원본을 남기지 못해" in r.json()["detail"]
    assert doc.read_bytes() == raw


def test_hard_link_mode_and_inode_stay(doc, tmp_path):
    twin = tmp_path / "twin.txt"
    os.link(doc, twin)
    os.chmod(doc, 0o640)
    before = doc.stat()
    assert save(doc).status_code == 200
    after = doc.stat()
    assert (after.st_ino, after.st_nlink, after.st_mode) == (before.st_ino, 2, before.st_mode)
    assert twin.read_bytes() == doc.read_bytes()


def test_old_ones_are_removed(doc, monkeypatch):
    monkeypatch.setattr(backup, "KEEP_PER_DOC", 3)
    for i in range(6):
        assert save(doc, f"글 {i}").status_code == 200
    assert [k.read_bytes().split(b"\r\n")[0].decode() for k in kept(doc)] == ["글 2", "글 3", "글 4"]

    # 전체 상한: 다른 문서의 오래된 것부터 지우고, 우리 이름이 아닌 파일은 두고, 방금 것은 남긴다
    other = doc.with_name("다른.md")
    other.write_text("가\n")
    mine = backup.folder(doc) / "내가 둔 파일.txt"
    mine.write_text("x")
    monkeypatch.setattr(backup, "KEEP_BYTES", 1)
    assert save(other).status_code == 200
    assert kept(doc) == [] and mine.exists()
    assert len(kept(other)) == 1
