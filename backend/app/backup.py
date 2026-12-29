"""저장하기 직전의 원본을 남긴다.

문서는 제자리에 쓰므로(만든 날과 Finder 태그를 지키려고) 쓰는 중에 전원이 끊기면 새 글과 옛 글이
섞일 수 있다. 그때 되살릴 원본이다. 상태 폴더의 backups 아래에 문서와 같은 경로로 폴더를 만들고
그 안에 UTC 시각을 이름으로 둔다(끝의 Z). Z가 없는 것은 현지 시각으로 짓던 때의 것이다.
    ~/.local/share/mdedit/backups/Users/me/notes/할일.md/20261229-181502-123456Z.md
"""
from __future__ import annotations

import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from app.config import state_dir

KEEP_PER_DOC = 20
KEEP_FILES = 2000
KEEP_BYTES = 200 * 1024 * 1024
_NAME = re.compile(r"\d{8}-\d{6}-\d{6}Z?\.md")


def folder(doc: Path) -> Path:
    full = doc.resolve()
    return state_dir() / "backups" / full.relative_to(full.anchor)


def sync(fd: int) -> None:
    """디스크까지 내려 쓴다. 맥의 fsync는 디스크 안의 임시 기억에서 멈춘다."""
    try:
        import fcntl

        fcntl.fcntl(fd, fcntl.F_FULLFSYNC)
    except (ImportError, AttributeError, OSError):
        os.fsync(fd)


def keep(doc: Path, data: bytes) -> Path:
    """data를 남기고 그 자리를 준다. 남기지 못하면 OSError를 낸다(그때는 문서를 쓰지 않는다)."""
    home = folder(doc)
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(state_dir() / "backups", 0o700)  # 문서에 무엇이 있을지 몰라 본인만 보게 한다
    path = home / f"{datetime.now(timezone.utc):%Y%m%d-%H%M%S-%f}Z.md"
    part = path.with_suffix(".part")
    try:
        with open(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
            f.write(data)
            f.flush()
            sync(f.fileno())
        os.replace(part, path)
        fd = os.open(home, os.O_RDONLY)
        try:
            sync(fd)
        finally:
            os.close(fd)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return path


def prune(newest: Path) -> None:
    """오래된 것부터 지운다. 방금 남긴 것은 지우지 않는다. 이름이 우리 것이 아니면 건드리지 않는다.

    순서는 이름이 아니라 파일의 수정 시각으로 정한다. 현지 시각으로 지은 옛 이름이 섞여 있고,
    시간대를 옮기면 이름의 순서가 실제와 다르다.
    """
    root = state_dir() / "backups"
    try:
        same = [p for p in newest.parent.iterdir() if _NAME.fullmatch(p.name) and p != newest]
        same.sort(key=lambda p: p.stat().st_mtime_ns, reverse=True)
        for old in same[KEEP_PER_DOC - 1:]:
            old.unlink()
        for part in newest.parent.glob("*.part"):  # 남기다가 끊긴 조각
            if time.time() - part.stat().st_mtime > 3600:
                part.unlink()
        found = []
        for where, _, names in os.walk(root):
            for name in names:
                if _NAME.fullmatch(name):
                    p = Path(where) / name
                    info = p.stat()
                    found.append((info.st_mtime_ns, p, info.st_size))
        found.sort()
        total = sum(size for _, _, size in found)
        count = len(found)
        for _, p, size in found:
            if count <= KEEP_FILES and total <= KEEP_BYTES:
                break
            if p == newest:
                continue
            p.unlink()
            count -= 1
            total -= size
            for up in p.parents:  # 빈 폴더를 치운다
                if up == root or any(up.iterdir()):
                    break
                up.rmdir()
    except OSError:
        pass  # 못 치워도 저장은 된 것이다. 다음 저장 때 다시 치운다
