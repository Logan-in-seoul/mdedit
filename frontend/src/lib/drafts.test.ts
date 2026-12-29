import { beforeEach, expect, it } from "vitest";
import { loadDrafts, newDraft, placeOf, putDraft, type Target } from "./drafts";

const ROW = "| 확인 | 대기 |";
const sec = (n: string, row = ROW) => [`## ${n}`, "", "| 항목 | 상태 |", "|---|---|", row, ""];
const block = (line: number, old: string): Target => ({ kind: "block", start: line, end: line, old });
const twins = [...sec("가"), ...sec("나")];
const d = newDraft(block(11, ROW), twins, 10, "나에 쓴 글");

beforeEach(() => localStorage.clear());

it("위에 줄이 늘어도 고치던 쪽을 찾는다", () => {
  expect(placeOf(d, ["새 줄", "", ...twins])).toBe(12);
});
it("고치던 행이 바뀌고 쌍둥이만 남으면 모른다고 한다", () => {
  expect(placeOf(d, [...sec("가"), ...sec("나", "| 남이 바꿈 | 끝 |")])).toBe(-1);
});
it("고치던 할 일이 완료되고 다음 구역에 똑같이 새로 생기면 모른다고 한다", () => {
  const one = newDraft(block(5, ROW), sec("월"), 4, "x");
  expect(placeOf(one, [...sec("월", "| 확인 | 완료 |"), ...sec("화")])).toBe(-1);
  expect(placeOf(d, [...sec("가"), ...sec("나", "| 확인 | 완료 |"), ...sec("다")])).toBe(-1);
});
it("똑같은 줄만 이어진 곳도 원본이 그대로면 줄로 찾는다", () => {
  const rows = ["| 가 | 나 |", "|---|---|", "|  |  |", "|  |  |", "|  |  |", "|  |  |"];
  expect(placeOf(newDraft(block(4, "|  |  |"), rows, 3, "x"), rows)).toBe(3);
});
it("문서 처음과 끝에서도 찾는다", () => {
  const all = ["하나"];
  expect(placeOf(newDraft(block(1, "하나"), all, 0, "x"), all)).toBe(0);
  expect(placeOf(newDraft(block(1, "하나"), all, 0, "x"), ["앞", "하나"])).toBe(-1);
});
it("번호가 다른 글은 같은 자리여도 건드리지 않는다", () => {
  const other = newDraft(block(11, ROW), twins, 10, "나중 글");
  putDraft("p", d, "나에 쓴 글");
  putDraft("p", other, "나중 글");
  putDraft("p", other, null);
  expect(loadDrafts("p").map((x) => x.value)).toEqual(["나에 쓴 글"]);
});
