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
from collections import Counter, OrderedDict
from pathlib import Path

from app import backup
from app.fs import (
    EXTERNAL_SCHEME, FileNotFoundInVault, resolve_external, resolve_virtual_path,
)
from app.schema import AppConfig


class EditConflict(Exception):
    """화면이 보던 글과 파일이 다르다. now는 지금 파일의 줄, region은 그 자리에 지금 있는 줄 범위."""

    def __init__(self, message: str, now: list[str] | None = None, region: tuple[int, int] | None = None):
        super().__init__(message)
        self.now = now
        self.region = region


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


def _locate(base: list[str], now: list[str], start: int, stop: int) -> int:
    """화면이 보던 원본(base)의 start:stop 줄이 지금 파일 어디에 있는지 찾는다.

    글이 같다는 것만으로는 자리를 정하지 않는다. 같은 줄이 여러 번 나오는 문서가 많고(「- 확인」,
    같은 모양의 표), 하나뿐이던 줄도 완료로 바뀐 뒤 다음 구역에 똑같이 새로 생긴다.
    양쪽 문서에 한 번씩만 나오는 줄을 말뚝으로 삼아, 위아래 말뚝 사이가 통째로 그대로일 때만
    따라간다. 바로 옆이 바뀌면 쓰지 않는 것은 git 병합과 같다. 그 밖에는 EditConflict를 낸다.
    """
    if base == now:
        return start
    in_base, in_now = Counter(base), Counter(now)
    place = {x: i for i, x in enumerate(now)}

    def stake(i: int) -> bool:
        return bool(base[i].strip()) and in_base[base[i]] == 1 == in_now[base[i]]

    # 위아래에서 가장 가까운 말뚝. 없으면 문서 끝이 말뚝이다.
    up = next((i for i in range(start - 1, -1, -1) if stake(i)), -1)
    down = next((i for i in range(stop, len(base)) if stake(i)), len(base))
    lo = place[base[up]] + 1 if up >= 0 else 0
    hi = place[base[down]] if down < len(base) else len(now)
    if now[lo:hi] == base[up + 1:down]:
        return lo + start - up - 1
    # 위쪽 말뚝부터 고치던 글까지 그대로면 바로 아래만 바뀐 것이다. 쓰지는 않고 그 자리를 보여 준다.
    head = base[up + 1:stop]
    if now[lo:lo + len(head)] == head:
        region = (lo + start - up - 1, lo + len(head))
    else:
        region = _region(now, lo, hi, base[up + 1:start], base[stop:down])
    raise EditConflict("그 사이 이 부분이나 바로 옆이 파일에서 바뀌었습니다", now, region)


def _region(now: list[str], lo: int, hi: int, above: list[str], below: list[str]) -> tuple[int, int] | None:
    """고치던 글이 있던 자리에 지금 있는 줄 범위. 바로 앞뒤 글이 그대로일 때만 안다."""
    lo, hi = lo + len(above), hi - len(below)
    if lo >= hi or now[lo - len(above):lo] != above or now[hi:hi + len(below)] != below:
        return None
    while lo < hi and not now[lo].strip():
        lo += 1
    while lo < hi and not now[hi - 1].strip():
        hi -= 1
    return (lo, hi) if lo < hi else None


def _write(p: Path, data: bytes) -> None:
    """제자리에 쓴다. 새 파일로 바꿔치면 만든 날(최근 활동이 쓴다)과 Finder 태그가 사라진다.

    쓰기 전에 원본을 상태 폴더에 남긴다(backup.py). 남기지 못하면 문서를 쓰지 않는다.
    쓰다가 실패하면 원래 바이트를 되돌려 놓는다.
    """
    before = p.read_bytes()
    try:
        kept = backup.keep(p, before)
    except OSError as exc:
        raise EditRefused(f"저장하기 전 원본을 남기지 못해 저장하지 않았습니다({exc.strerror})") from exc
    try:
        _overwrite(p, data)
    except OSError:
        _overwrite(p, before)
        raise
    backup.prune(kept)


def _overwrite(p: Path, data: bytes) -> None:
    with open(p, "r+b") as f:
        f.write(data)
        f.truncate()
        f.flush()
        backup.sync(f.fileno())


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _remember(p: Path, before: bytes, after: bytes) -> str:
    token = secrets.token_hex(8)
    _UNDO[token] = (str(p), _digest(after), before)
    while len(_UNDO) > _KEEP:
        _UNDO.popitem(last=False)
    return token


def replace_lines(virtual: str, start: int, end: int, base: str, new: str, config: AppConfig) -> str:
    """base(열 때 받은 원본)의 start~end 줄을 new로 바꾸고 되돌리기 표를 준다. new가 비면 뺀다."""
    p = _path(virtual, config)
    seen = base.split("\n")
    if not 1 <= start <= end <= len(seen):
        raise EditRefused("줄 범위가 문서 밖입니다")
    with _LOCK:
        before = p.read_bytes()
        lines, eols = _split(_decode(before))
        at = _locate(seen, lines, start - 1, end)
        stop = at + end - start + 1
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
