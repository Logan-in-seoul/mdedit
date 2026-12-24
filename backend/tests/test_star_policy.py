"""별표 기준: 스크립트 별표의 거절, 일정 뒤 자동 해제, 사용 기록."""
from __future__ import annotations

import time
from datetime import date, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import index as fts_index
from app import star_policy
from app.main import app, set_config
from app.schema import AppConfig, RootConfig

UI = {"origin": "http://localhost:8787"}
SCR = "---\ntype: 대본\n---\n# 대본\n"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    root = tmp_path / "common"
    for rel, text in {
        "plain.md": "# 메모\n",
        "talk.md": SCR,
        "recon/found.md": SCR,
        "briefs/task.md": SCR,
        "briefs/study/learn.md": "---\ntype: 학습\n---\n# 학습\n",
    }.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text, encoding="utf-8")
    fts_index.init_db(tmp_path / "state")
    cfg = AppConfig(roots=[RootConfig(name="common", path=root)])
    fts_index.refresh(cfg)
    set_config(cfg)
    return TestClient(app)


def put(client: TestClient, rel: str, headers=None) -> int:
    return client.put("/api/starred", params={"path": f"common://{rel}"}, headers=headers).status_code


def age(days: int) -> None:
    db = fts_index.get_db()
    db.execute("UPDATE starred SET starred_at = ?", (int(time.time()) - days * 86400,))
    db.commit()


def actions() -> list[str]:
    return [a for (a,) in fts_index.get_db().execute("SELECT action FROM star_log ORDER BY rowid")]


@pytest.mark.parametrize("rel", ["plain.md", "recon/found.md", "briefs/task.md"])
def test_script_star_rejected(client: TestClient, rel: str):
    assert put(client, rel) == 422
    assert client.get("/api/starred").json()["paths"] == []
    assert actions() == ["reject"]


@pytest.mark.parametrize("rel", ["talk.md", "briefs/study/learn.md"])
def test_script_star_allowed_for_reading_documents(client: TestClient, rel: str):
    assert put(client, rel) == 200


def test_human_star_has_no_condition_and_never_expires(client: TestClient):
    assert put(client, "recon/found.md", UI) == 200
    age(60)
    body = client.get("/api/starred").json()
    assert body["paths"] == ["common://recon/found.md"]
    assert body["files"][0]["until"] is None


def test_script_star_expires_and_can_be_pinned_again(client: TestClient):
    put(client, "talk.md")
    assert client.get("/api/starred").json()["files"][0]["until"] == (
        date.today() + timedelta(days=star_policy.DEFAULT_DAYS)
    ).isoformat()
    age(star_policy.DEFAULT_DAYS + 1)
    assert client.get("/api/starred").json()["paths"] == []
    assert actions() == ["star", "expire"]
    assert put(client, "talk.md", UI) == 200


def test_script_restar_keeps_human_pin(client: TestClient):
    put(client, "talk.md", UI)
    put(client, "talk.md")
    age(60)
    assert client.get("/api/starred").json()["paths"] == ["common://talk.md"]


def test_last_day():
    on = date(2026, 12, 9)
    assert star_policy.last_day("a/2026-12-14-x.md", "", on) == date(2026, 12, 14)
    assert star_policy.last_day("a/2026-12-01-x.md", "", on) == on
    assert star_policy.last_day("a/x.md", "---\nuntil: 2026-12-04\n---\n", on) == date(2026, 12, 4)


def test_usage_logged(client: TestClient):
    assert client.post("/api/usage", params={"path": "common://talk.md", "src": "pinned"}).status_code == 200
    assert client.post("/api/usage", params={"path": "common://talk.md", "src": "x"}).status_code == 422
    rows = fts_index.get_db().execute("SELECT path, src FROM usage_log").fetchall()
    assert rows == [("common://talk.md", "pinned")]


def test_old_database_gets_actor_column(tmp_path: Path):
    state = tmp_path / "old"
    state.mkdir()
    import sqlite3
    db = sqlite3.connect(state / "index.db")
    db.execute("CREATE TABLE starred (path TEXT PRIMARY KEY, starred_at INTEGER NOT NULL)")
    db.execute("INSERT INTO starred VALUES ('common://a.md', 1)")
    db.commit()
    db.close()
    fts_index.init_db(state)
    assert fts_index.get_db().execute("SELECT by FROM starred").fetchall() == [("ui",)]
    assert fts_index.sweep_starred(lambda _: "") == {}
    assert fts_index.list_starred() == ["common://a.md"]


def test_unlogged_agent_star_is_kept(client: TestClient, tmp_path: Path):
    """누가 걸었는지 기록이 없는 agent 행은 다시 열 때 사람 것으로 본다. 기록이 있으면 그대로다."""
    put(client, "talk.md")
    db = fts_index.get_db()
    db.execute("INSERT INTO starred (path, starred_at, by) VALUES ('common://plain.md', 1, 'agent')")
    db.commit()
    fts_index.init_db(tmp_path / "state")
    rows = dict(fts_index.get_db().execute("SELECT path, by FROM starred").fetchall())
    assert rows == {"common://plain.md": "ui", "common://talk.md": "agent"}


def test_unreadable_document_keeps_star(client: TestClient, tmp_path: Path):
    put(client, "talk.md")
    age(60)
    (tmp_path / "common" / "talk.md").rename(tmp_path / "moved.md")
    assert client.get("/api/starred").json()["paths"] == ["common://talk.md"]


def test_star_pinned_during_sweep_is_kept(client: TestClient):
    put(client, "talk.md")
    age(60)

    def pin_while_reading(path: str) -> str:
        fts_index.star(path, "ui")
        return SCR

    fts_index.sweep_starred(pin_while_reading)
    assert fts_index.list_starred() == ["common://talk.md"]
    assert "expire" not in actions()


def test_expired_star_is_listed_and_restored(client: TestClient):
    put(client, "talk.md")
    age(60)
    body = client.get("/api/starred").json()
    assert body["paths"] == []
    assert [f["path"] for f in body["expired"]] == ["common://talk.md"]
    # 되돌리면 사람 별표가 되어 다시 빠지지 않는다
    assert put(client, "talk.md", UI) == 200
    age(60)
    body = client.get("/api/starred").json()
    assert body["paths"] == ["common://talk.md"]
    assert body["expired"] == []
    # 사람이 직접 뗀 것은 저절로 빠진 목록에 들어가지 않는다
    client.delete("/api/starred", params={"path": "common://talk.md"}, headers=UI)
    assert client.get("/api/starred").json()["expired"] == []


@pytest.mark.parametrize("value", ["2027-03-01 # 발표", "2027/03/01", "2027-3-1"])
def test_unreadable_until_is_rejected_and_never_expires(client: TestClient, tmp_path: Path, value: str):
    talk = tmp_path / "common" / "talk.md"
    bad = SCR.replace("type: 대본", f"type: 대본\nuntil: {value}")
    talk.write_text(bad, encoding="utf-8")
    assert put(client, "talk.md") == 422
    talk.write_text(SCR, encoding="utf-8")
    assert put(client, "talk.md") == 200
    talk.write_text(bad, encoding="utf-8")
    age(60)
    assert client.get("/api/starred").json()["paths"] == ["common://talk.md"]


def test_empty_file_keeps_star(client: TestClient, tmp_path: Path):
    put(client, "talk.md")
    age(60)
    (tmp_path / "common" / "talk.md").write_text("", encoding="utf-8")
    assert client.get("/api/starred").json()["paths"] == ["common://talk.md"]
