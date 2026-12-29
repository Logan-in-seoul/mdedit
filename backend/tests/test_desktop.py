"""맥 앱 창. 진짜 창은 띄우지 않고, 창에 무엇을 시키는지만 본다."""
import importlib.util
import sys
import types
from pathlib import Path

import pytest


@pytest.fixture
def desktop(monkeypatch, tmp_path):
    monkeypatch.setenv("MDEDIT_STATE_DIR", str(tmp_path / "state"))
    path = Path(__file__).parents[2] / "desktop" / "main.py"
    spec = importlib.util.spec_from_file_location("mdedit_desktop", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_window_keeps_browser_storage(desktop, monkeypatch, tmp_path):
    """저장소를 비우면 저장하지 않은 글이 창을 닫을 때 사라진다."""
    calls = {}
    fake = types.SimpleNamespace(
        create_window=lambda *a, **k: None,
        start=lambda **k: calls.update(k),
    )
    monkeypatch.setitem(sys.modules, "webview", fake)
    monkeypatch.setattr(desktop, "_install_macos_open_handler", lambda port: None)
    desktop._open_window(8787)
    assert calls == {"private_mode": False, "storage_path": str(tmp_path / "state" / "webview")}
