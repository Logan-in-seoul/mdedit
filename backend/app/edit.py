"""문서 고쳐 쓰기. 고친 줄만 바꾸고 나머지 바이트는 한 자도 건드리지 않는다.

공개 편집기 여섯은 문서를 자기 구조로 읽었다가 전체를 다시 써서, 고치지 않은 줄까지
바뀐다(743줄 문서에서 206~353줄, 2026-12-30). 여기서는 원본의 줄 범위만 잘라 끼운다.
"""
from __future__ import annotations

import hashlib
import os
import re
import secrets
import threading
from collections import OrderedDict
from pathlib import Path

from app.fs import (
    EXTERNAL_SCHEME, FileNotFoundInVault, resolve_external, resolve_virtual_path,
)
from app.schema import AppConfig


class EditConflict(Exception):
    """화면이 보던 글과 파일이 다르다."""


class EditRefused(Exception):
    """고쳐 쓰지 않는 파일이다."""


_LOCK = threading.Lock()
_EOL_RE = re.compile(r"(\r\n|\n)")
_KEEP = 50
# 되돌리기: token -> (경로, 쓴 뒤 지문, 쓰기 전 바이트)
_UNDO: OrderedDict[str, tuple[str, str, bytes]] = OrderedDict()


def _path(virtual: str, config: AppConfig) -> Path:
    if virtual.startswith(EXTERNAL_SCHEME):
        p = resolve_external(virtual)
    else:
        p = resolve_virtual_path(virtual, config)
    if not p.is_file():
        raise FileNotFoundInVault(f"file not found: {virtual}")
    if p.suffix.lower() != ".md":
        raise EditRefused(".md 문서만 고칠 수 있습니다")
    return p


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise EditRefused("UTF-8이 아닌 문서라 고치지 않습니다") from exc


def _split(text: str) -> tuple[list[str], list[str]]:
    """줄과 줄 끝을 나눈다. 이어 붙이면 원본과 같다."""
    parts = _EOL_RE.split(text)
    return parts[0::2], parts[1::2] + [""]


def read_source(virtual: str, config: AppConfig) -> str:
    return "\n".join(_split(_decode(_path(virtual, config).read_bytes()))[0])


def _find(lines: list[str], start: int, old: list[str]) -> int:
    """old가 있는 줄 자리(0부터). 위쪽 글이 늘거나 줄어 밀렸으면 한 곳뿐일 때만 따라간다."""
    n = len(old)
    if lines[start:start + n] == old:
        return start
    if any(line.strip() for line in old):
        at = [i for i in range(len(lines) - n + 1) if lines[i:i + n] == old]
        if len(at) == 1:
            return at[0]
    raise EditConflict("그 사이 이 부분이 파일에서 바뀌어 저장하지 않았습니다")


def _write(p: Path, data: bytes) -> None:
    """제자리에 쓴다. 새 파일로 바꿔치면 만든 날(최근 활동이 쓴다)과 Finder 태그가 사라진다.

    쓰다가 실패하면 원래 바이트를 되돌려 놓는다.
    """
    before = p.read_bytes()
    try:
        _overwrite(p, data)
    except OSError:
        _overwrite(p, before)
        raise


def _overwrite(p: Path, data: bytes) -> None:
    with open(p, "r+b") as f:
        f.write(data)
        f.truncate()
        f.flush()
        os.fsync(f.fileno())


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _remember(p: Path, before: bytes, after: bytes) -> str:
    token = secrets.token_hex(8)
    _UNDO[token] = (str(p), _digest(after), before)
    while len(_UNDO) > _KEEP:
        _UNDO.popitem(last=False)
    return token


def replace_lines(virtual: str, start: int, end: int, old: str, new: str, config: AppConfig) -> str:
    """원본의 start~end 줄을 new로 바꾸고 되돌리기 표를 준다. new가 비면 그 줄들을 뺀다."""
    p = _path(virtual, config)
    old_lines = old.split("\n")
    if end - start + 1 != len(old_lines):
        raise EditConflict("줄 범위와 글이 맞지 않아 저장하지 않았습니다")
    with _LOCK:
        before = p.read_bytes()
        lines, eols = _split(_decode(before))
        at = _find(lines, start - 1, old_lines)
        stop = at + len(old_lines)
        eol = eols[at] or eols[0] or "\n"
        head = "".join(a + b for a, b in zip(lines[:at], eols[:at]))
        tail = "".join(a + b for a, b in zip(lines[stop:], eols[stop:]))
        fresh = eol.join(new.replace("\r\n", "\n").split("\n")) + eols[stop - 1] if new else ""
        after = (head + fresh + tail).encode("utf-8")
        if after != before:
            _write(p, after)
        return _remember(p, before, after)


def undo(virtual: str, token: str, config: AppConfig) -> str:
    """저장하기 직전 바이트로 돌린다. 그 뒤 파일이 또 바뀌었으면 돌리지 않는다."""
    p = _path(virtual, config)
    with _LOCK:
        entry = _UNDO.get(token)
        if entry is None or entry[0] != str(p):
            raise EditConflict("되돌릴 기록이 없습니다")
        now = p.read_bytes()
        if _digest(now) != entry[1]:
            raise EditConflict("저장한 뒤 파일이 또 바뀌어 되돌리지 않았습니다")
        _write(p, entry[2])
        del _UNDO[token]
        return _remember(p, now, entry[2])
