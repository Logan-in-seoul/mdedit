import { describe, expect, it } from "vitest";
import { blockAt, cellSpans, mapSource, nthIndex, putCell, sameCell, showCell } from "./blocks";

const cells = (row: string, col = 0) => cellSpans(row, col).map((s) => row.slice(s.from, s.to));

describe("cellSpans", () => {
  it("칸 글자만 짚는다", () => {
    expect(cells("| 상자   | 17 | a \\| b |")).toEqual(["상자", "17", "a \\| b"]);
    expect(cells("가 | 나")).toEqual(["가", "나"]);
    expect(cells("| 가 | | 나 |")).toEqual(["가", "", "나"]);
    expect(cells("||")).toEqual([""]);
  });
  it("인용 안의 표는 표가 시작하는 자리부터 센다", () => {
    expect(cells("> | 가 | 나 |", 2)).toEqual(["가", "나"]);
  });
});

describe("putCell", () => {
  const row = "| 상자   | 17 | a \\| b |";
  it("다른 칸과 공백을 건드리지 않는다", () => {
    expect(putCell(row, cellSpans(row)[1], "999")).toBe("| 상자   | 999 | a \\| b |");
  });
  it("보여 준 글을 그대로 저장하면 원본과 같다", () => {
    for (const s of cellSpans(row)) expect(putCell(row, s, showCell(row.slice(s.from, s.to)))).toBe(row);
  });
  it("막대와 줄바꿈이 표를 깨지 않는다", () => {
    expect(putCell(row, cellSpans(row)[0], "x|y\nz")).toBe("| x\\|y<br>z   | 17 | a \\| b |");
  });
  it("빈 칸에 쓴다", () => {
    expect(putCell("| 가 | | 나 |", cellSpans("| 가 | | 나 |")[1], "새")).toBe("| 가 | 새 | 나 |");
    expect(putCell("|가||", cellSpans("|가||")[1], "새")).toBe("|가|새 |");
  });
});

describe("putCell은 무엇을 써도 칸 수를 지킨다", () => {
  const rows = ["|1|2|", "| 1 | 2 |", "1 | 2", "1|2"];
  const values = ["C:\\", "a\\|b", "a\\\\|b", "|", "\\", "\\\\", "", "x|", "`a|b`", "줄\n둘",
    "- 할 일", "> 인용", "# 제목", "1. 하나", "2) 둘", "```", "<div>", "* 별", "***", "~~~", "[^1]: 주", "[a]: b", "---", ":-", "$$", "$$ x", ":::", "%%"];
  for (const row of rows)
    for (const v of values)
      for (const i of [0, 1])
        it(`${row} ${i}번 칸에 ${JSON.stringify(v)}`, () => {
          const next = putCell(row, cellSpans(row)[i], v);
          const spans = cellSpans(next);
          expect(spans).toHaveLength(2);
          const other = 1 - i;
          expect(next.slice(spans[other].from, spans[other].to)).toBe(String(other + 1));
          // 다시 열어 그대로 저장하면 바뀌지 않는다
          const shown = showCell(next.slice(spans[i].from, spans[i].to));
          // 막대 앞 역빗금 하나는 마크다운의 역빗금 글자(\\\\)로 적힌다
          expect(shown).toBe(v === "a\\|b" ? "a\\\\|b" : v.replace(/\n/g, "<br>"));
          expect(putCell(next, spans[i], shown)).toBe(next);
          // 화면을 그리는 해석기도 두 칸으로 본다
          const table = mapSource(`| h | h |\n|---|---|\n${next}`);
          expect(table.tables.get(1)).toHaveLength(2);
          expect(table.blocks).toHaveLength(1);
        });
});

describe("mapSource", () => {
  const body = "# 제목\n\n글 하나\n이어진 줄\n\n- 목록\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n\n끝";
  it("줄로 블록을 찾는다", () => {
    const m = mapSource(body);
    expect(blockAt(m, 4)).toMatchObject({ start: 3, end: 4, type: "paragraph" });
    expect(blockAt(m, 5)).toBeNull();
    expect(blockAt(m, 10)).toMatchObject({ start: 6, type: "list" });
  });
  it("목록 안 표의 행 자리를 준다", () => {
    const rows = mapSource(body).tables.get(8)!;
    expect(rows).toEqual([{ line: 8, column: 2 }, { line: 10, column: 2 }]);
  });
});

it("nthIndex는 같은 낱말 가운데 누른 것을 고른다", () => {
  expect(nthIndex("가 나 가", "가", 1)).toBe(4);
  expect(nthIndex("가 나 가", "가", 9)).toBe(4);
  expect(nthIndex("가", "다", 0)).toBe(-1);
});

it("sameCell은 열이 늘거나 자리가 바뀐 행을 같은 칸으로 보지 않는다", () => {
  expect(sameCell("| 1 | 2 |", "| 1 | 5 |", 1)).toBe(true);
  expect(sameCell("| 1 | 2 |", "| 9 | 2 |", 1)).toBe(true);
  expect(sameCell("| 1 | 2 |", "| 1 | 새값 | 2 |", 1)).toBe(false);
  expect(sameCell("| 1 | 2 |", "| 2 | 1 |", 1)).toBe(false);
});
