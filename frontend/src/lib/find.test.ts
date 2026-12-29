import { describe, expect, it } from "vitest";
import { findRanges, findRangesLoose } from "./find";

const dom = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};

describe("findRanges", () => {
  it("굵은 글자와 링크로 끊긴 말도 찾는다", () => {
    const r = findRanges(dom("<p>창고 <b>이전</b> <a>계획</a>표</p>"), "이전 계획표");
    expect(r.map((x) => x.toString())).toEqual(["이전 계획표"]);
  });
  it("다른 문단이나 표 칸의 글자를 이어 붙이지 않는다", () => {
    expect(findRanges(dom("<p>가나</p><p>다라</p>"), "나다")).toHaveLength(0);
    expect(findRanges(dom("<table><tr><td>12</td><td>34</td></tr></table>"), "23")).toHaveLength(0);
  });
  it("대소문자를 가리지 않고 모두 찾고, 접기 단추 글자는 세지 않는다", () => {
    const c = dom('<h2><button class="fold-toggle">▾</button>Box box</h2><p>BOX</p>');
    expect(findRanges(c, "box")).toHaveLength(3);
    expect(findRanges(c, "▾")).toHaveLength(0);
  });
  it("빈 말은 찾지 않는다", () => {
    expect(findRanges(dom("<p>가 나</p>"), " ")).toHaveLength(0);
  });
});

describe("findRangesLoose", () => {
  it("통째로 없으면 가장 긴 낱말로 찾는다", () => {
    const r = findRangesLoose(dom("<p>상자를 창고로</p>"), "창고 상자를");
    expect(r.query).toBe("상자를");
    expect(r.ranges).toHaveLength(1);
  });
});
