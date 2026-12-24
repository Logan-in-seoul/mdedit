"""별표 기준.

별표는 앞둔 일정에서 직접 펴 놓고 읽는 문서(대본, 작전서, 학습 자료)에만 달고, 일정이 지나면 뗀다.
화면에서 사람이 누른 별표에는 어느 조건도 걸지 않는다. 스크립트가 거는 별표만 판정한다.
"""
from __future__ import annotations

import re
from datetime import date, timedelta

ALLOWED_TYPES = ("대본", "작전서", "학습")
# 조사 결과, 지시서, 메모리는 작업 재료다. 지시서 하위 폴더의 학습 자료는 type 으로 가른다.
MATERIAL = re.compile(r"(^|/)(recon|memory)/|(^|/)briefs/[^/]+\.md$")
DEFAULT_DAYS = 7
_NAME_DATE = re.compile(r"20\d{2}-\d{2}-\d{2}")


def frontmatter(text: str, key: str) -> str | None:
    lines = text.lstrip("﻿").split("\n")
    if not lines or lines[0].strip() != "---":
        return None
    for line in lines[1:40]:
        if line.strip() == "---":
            break
        name, sep, value = line.partition(":")
        if sep and name.strip() == key:
            return value.strip().strip("\"'") or None
    return None


def reject_reason(rel: str, text: str) -> str | None:
    """스크립트가 거는 별표를 거절할 이유. 달 수 있으면 None."""
    if MATERIAL.search(rel):
        return "작업 재료(recon, 지시서, 메모리)에는 별표를 달지 않습니다. 보여 줄 때는 POST /api/open 으로 엽니다."
    if frontmatter(text, "type") not in ALLOWED_TYPES:
        return (
            "별표는 대본, 작전서, 학습 자료에만 답니다. 해당하면 파일 첫머리에 "
            "`type: 대본|작전서|학습` 을 넣고, 아니면 POST /api/open 으로 엽니다."
        )
    until = frontmatter(text, "until")
    if until and not _parse(until):
        return f"`until: {until}` 을 날짜로 읽지 못했습니다. `until: 2027-03-01` 처럼 날짜만 적습니다."
    return None


def _parse(value: str | None) -> date | None:
    try:
        return date.fromisoformat(value) if value else None
    except ValueError:
        return None


def last_day(rel: str, text: str, starred_on: date) -> date | None:
    """별표가 남는 마지막 날. `until:` 이 있으면 그날, 파일 이름에 날짜가 있으면 그날,
    둘 다 없으면 건 날부터 7일. 이름의 날짜가 건 날보다 앞서면 건 날까지 둔다.
    `until:` 을 적었는데 날짜로 읽지 못하면 None 이고, 그 별표는 떼지 않는다."""
    until = frontmatter(text, "until")
    if until:
        return _parse(until)
    found = _NAME_DATE.search(rel.rsplit("/", 1)[-1])
    named = _parse(found.group(0)) if found else None
    if named:
        return max(named, starred_on)
    return starred_on + timedelta(days=DEFAULT_DAYS)
