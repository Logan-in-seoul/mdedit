import { beforeEach, expect, it } from "vitest";
import { loadDrafts, newDraft, placeOf, putDraft, type Target } from "./drafts";

const ROW = "| 확인 | 대기 |";
const sec = (n: string) => [`## ${n}`, "", "| 항목 | 상태 |", "|---|---|", ROW, ""];
const twins = [...sec("가"), ...sec("나")];
const target: Target = { kind: "cell", start: 11, end: 11, old: ROW, cell: { table: 9, row: 1, col: 1 } };
const d = newDraft(target, twins, 10, "나에 쓴 글");

beforeEach(() => localStorage.clear());

it("위에 줄이 늘어도 고치던 쪽을 찾는다", () => {
  expect(placeOf(d, ["새 줄", "", ...twins])).toBe(12);
});
it("고치던 행이 바뀌고 쌍둥이만 남으면 모른다고 한다", () => {
  expect(placeOf(d, twins.map((l, i) => (i === 10 ? "| 남이 바꿈 | 끝 |" : l)))).toBe(-1);
});
it("앞뒤 글까지 같은 쌍둥이는 가르지 않는다", () => {
  const same = ["- 가", "- 확인", "- 나", "- 가", "- 확인", "- 나"];
  expect(placeOf(newDraft({ kind: "block", start: 2, end: 2, old: "- 확인" }, same, 1, "x"), same)).toBe(-1);
});
it("하나뿐인 글은 앞뒤가 바뀌어도 찾는다", () => {
  const one = newDraft({ kind: "block", start: 2, end: 2, old: "둘" }, ["하나", "둘", "셋"], 1, "x");
  expect(placeOf(one, ["고침", "더함", "둘", "고침"])).toBe(2);
});
it("번호가 다른 글은 같은 자리여도 건드리지 않는다", () => {
  const other = newDraft(target, twins, 10, "나중 글");
  putDraft("p", d, "나에 쓴 글");
  putDraft("p", other, "나중 글");
  putDraft("p", other, null);
  expect(loadDrafts("p").map((x) => x.value)).toEqual(["나에 쓴 글"]);
});
