import { useRef, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api, ApiError, type FileContent } from "../lib/api";
import { cellSpans, mapSource } from "../lib/blocks";
import { SaveState } from "./SaveState";
import { EditLayer, nextBullet, toggleTask } from "./EditLayer";

const RAW = "---\na: 1\n---\n\n글 하나\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |";
const body = RAW.split("\n").slice(4).join("\n");
const content = { path: "v://a.md", body, body_offset: 4, mtime: 1, size: 1, title: null, frontmatter: null } as FileContent;
const onSaved = vi.fn(async () => {});

function Page({ extra }: { extra?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div className="main">
      <div ref={ref}>
        <p data-line="1">글 하나</p>
        <table data-line="3">
          <tbody>
            <tr data-line="3"><th>가</th><th>나</th></tr>
            <tr data-line="5"><td>1</td><td>2</td></tr>
          </tbody>
        </table>
        {extra}
      </div>
      <EditLayer path="v://a.md" content={content} rendered="x" bodyRef={ref} onBusy={() => {}} onSaved={onSaved} />
    </div>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  vi.spyOn(api, "source").mockResolvedValue({ text: RAW });
});

it("문단을 두 번 눌러 고치면 원본 줄 번호로 그 줄만 보낸다", async () => {
  const save = vi.spyOn(api, "saveBlock").mockResolvedValue({ file: content, undo: "t" });
  render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = (await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement;
  fireEvent.input(area, { target: { value: "글 둘" } });
  expect(localStorage.getItem("mdedit:draft:v://a.md")).toContain("글 둘");
  fireEvent.keyDown(area, { key: "Enter", metaKey: true });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ path: "v://a.md", start: 5, end: 5, base: RAW, new: "글 둘" }));
  await waitFor(() => expect(localStorage.getItem("mdedit:draft:v://a.md")).toBeNull());
  expect(await screen.findByText("되돌리기")).toBeInTheDocument();
});

it("한글을 조합하는 중의 Enter는 저장하지 않는다", async () => {
  const save = vi.spyOn(api, "saveBlock").mockResolvedValue({ file: content, undo: "t" });
  render(<Page />);
  fireEvent.dblClick(screen.getByText("2"));
  const area = (await screen.findByLabelText("표 칸 고치기")) as HTMLTextAreaElement;
  area.value = "이십";
  fireEvent.keyDown(area, { key: "Enter", isComposing: true });
  fireEvent.keyDown(area, { key: "Enter", keyCode: 229 });
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(area, { key: "Enter" });
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ start: 9, end: 9, new: "| 1 | 이십 |" })));
});

async function reject(conflict: object) {
  const save = vi.spyOn(api, "saveBlock").mockRejectedValueOnce(new ApiError(409, "x", { message: "x", ...conflict }));
  render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = (await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement;
  fireEvent.input(area, { target: { value: "내 글" } });
  fireEvent.keyDown(area, { key: "s", ctrlKey: true });
  await screen.findByRole("alert");
  expect(area.value).toBe("내 글");
  expect(localStorage.getItem("mdedit:draft:v://a.md")).toContain("내 글");
  return save;
}

it("거절되면 서버가 짚은 자리의 글을 보이고, 바꾸면 그 자리에만 쓴다", async () => {
  const now = "새 머리\n\n중요한 다른 문단\n\n남의 글";
  const save = await reject({ source: now, start: 5, end: 5 });
  expect(screen.getByText("남의 글")).toBeInTheDocument();
  save.mockResolvedValue({ file: content, undo: "t" });
  fireEvent.click(screen.getByText("내 글로 바꾸기"));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ path: "v://a.md", start: 5, end: 5, base: now, new: "내 글" }));
});

it("자리를 모르면 바꾸기를 내놓지 않는다", async () => {
  await reject({ source: "다른 글" });
  expect(screen.queryByText("내 글로 바꾸기")).toBeNull();
});

it("저장하지 않은 글이 길면 잘린 것을 표시하고, 이어 쓰면 글 전체가 열린다", async () => {
  const long = "가나다라 ".repeat(20).trim();
  localStorage.setItem("mdedit:draft:v://a.md", JSON.stringify([{ target: { kind: "block", start: 5, end: 5, old: "글 하나" }, value: long, id: "a", above: [], below: ["", "| 가 | 나 |"], top: true, bottom: false }]));
  Element.prototype.scrollIntoView = vi.fn();
  render(<Page />);
  expect(screen.getByText(/저장하지 않은 글/).textContent).toMatch(/…」$/);
  fireEvent.click(screen.getByText("이어 쓰기"));
  expect(((await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement).value).toBe(long);
});

it("저장이 도는 동안에는 글을 받지 않고, 거절되면 다시 받는다", async () => {
  let fail!: (e: Error) => void;
  vi.spyOn(api, "saveBlock").mockReturnValue(new Promise((_, no) => (fail = no)));
  render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = (await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement;
  fireEvent.input(area, { target: { value: "하나" } });
  fireEvent.keyDown(area, { key: "Enter", metaKey: true });
  expect(area.readOnly).toBe(true);
  fail(new Error("x"));
  await waitFor(() => expect(area.readOnly).toBe(false));
  expect(area.value).toBe("하나");
});

it("남겨 둔 글은 다른 자리를 고치고 닫아도 그대로다", async () => {
  const kept = { target: { kind: "block", start: 5, end: 5, old: "글 하나" }, value: "길게 쓴 초안", id: "a", above: [], below: ["", "| 가 | 나 |"], top: true, bottom: false };
  localStorage.setItem("mdedit:draft:v://a.md", JSON.stringify([kept]));
  render(<Page />);
  fireEvent.dblClick(screen.getByText("2"));
  const area = await screen.findByLabelText("표 칸 고치기");
  fireEvent.input(area, { target: { value: "다른 글" } });
  expect(localStorage.getItem("mdedit:draft:v://a.md")).toContain("길게 쓴 초안");
  fireEvent.keyDown(area, { key: "Escape" });
  const left = JSON.parse(localStorage.getItem("mdedit:draft:v://a.md")!);
  expect(left.map((d: { value: string }) => d.value)).toEqual(["길게 쓴 초안", "다른 글"]);
  expect(left[0]).toEqual(kept);
});

it("Esc로 닫은 글은 다른 문단을 고치거나 문서를 떠나도 남는다", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const page = render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = await screen.findByLabelText("문단 고치기");
  fireEvent.input(area, { target: { value: "길게 쓴 글" } });
  fireEvent.keyDown(area, { key: "Escape" });
  fireEvent.dblClick(screen.getByText("2"));
  fireEvent.keyDown(await screen.findByLabelText("표 칸 고치기"), { key: "Escape" });
  page.unmount();
  render(<Page />);
  fireEvent.click(screen.getByText("이어 쓰기"));
  const again = (await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement;
  expect(again.value).toBe("길게 쓴 글");
  // 이어 쓰던 글을 손대지 않고 닫아도 남는다
  fireEvent.keyDown(again, { key: "Escape" });
  expect(screen.getByText("이어 쓰기")).toBeInTheDocument();
  fireEvent.click(screen.getByText("버리기"));
  expect(localStorage.getItem("mdedit:draft:v://a.md")).toBeNull();
});

// 똑같은 행이 두 구역에 있는 문서
const TWINS = "## A\n\n| 날짜 | 상태 |\n|---|---|\n| 확인 | 대기 |\n\n## B\n\n| 날짜 | 상태 |\n|---|---|\n| 확인 | 대기 |";
function Doc({ raw: first }: { raw: string }) {
  const [raw, setRaw] = useState(first);
  const ref = useRef<HTMLDivElement>(null);
  const lines = raw.split("\n");
  const map = mapSource(raw);
  return (
    <div className="main">
      <div ref={ref}>
        {map.blocks.map((b) =>
          b.type === "table" ? (
            <table key={b.start} data-line={b.start}>
              <tbody>
                {map.tables.get(b.start)!.map((r) => (
                  <tr key={r.line} data-line={r.line}>
                    {cellSpans(lines[r.line - 1]).map((c, i) => (
                      <td key={i} data-testid={`c${r.line}-${i}`}>{lines[r.line - 1].slice(c.from, c.to)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p key={b.start} data-line={b.start}>{lines.slice(b.start - 1, b.end).join("\n")}</p>
          ),
        )}
      </div>
      <EditLayer
        path="v://t.md"
        content={{ ...content, body: raw, body_offset: 0 }}
        rendered={raw}
        bodyRef={ref}
        onBusy={() => {}}
        onSaved={async (c) => setRaw(c.body)}
      />
    </div>
  );
}

async function leaveDraftInB() {
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(api, "source").mockResolvedValue({ text: TWINS });
  const page = render(<Doc raw={TWINS} />);
  fireEvent.dblClick(screen.getByTestId("c11-1"));
  fireEvent.input(await screen.findByLabelText("표 칸 고치기"), { target: { value: "B에 쓴 글" } });
  page.unmount();
}

it("고치던 행이 바뀌면 남겨 둔 글을 쌍둥이 행에 잇지 않는다", async () => {
  await leaveDraftInB();
  const copy = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText: copy } });
  const now = TWINS.split("\n").slice(0, 10).concat("| 남이 바꾼 행 | 끝 |").join("\n");
  vi.spyOn(api, "source").mockResolvedValue({ text: now });
  render(<Doc raw={now} />);
  fireEvent.click(screen.getByText("이어 쓰기"));
  await waitFor(() => expect(copy).toHaveBeenCalledWith("B에 쓴 글"));
  expect(localStorage.getItem("mdedit:draft:v://t.md")).toContain("B에 쓴 글");
  expect(screen.queryByLabelText("표 칸 고치기")).toBeNull();
});

it("위에 줄이 늘어 쌍둥이가 옛 줄 번호에 와도 남겨 둔 글을 넣지 않는다", async () => {
  await leaveDraftInB();
  const now = "1\n\n2\n\n3\n\n" + TWINS;
  vi.spyOn(api, "source").mockResolvedValue({ text: now });
  render(<Doc raw={now} />);
  fireEvent.dblClick(screen.getByTestId("c11-1"));
  const a = (await screen.findByLabelText("표 칸 고치기")) as HTMLTextAreaElement;
  expect(a.value).toBe("대기");
  fireEvent.keyDown(a, { key: "Escape" });
  fireEvent.dblClick(screen.getByTestId("c17-1"));
  expect(((await screen.findByLabelText("표 칸 고치기")) as HTMLTextAreaElement).value).toBe("B에 쓴 글");
});

it("그 사이 표에 열이 늘면 옆 칸을 덮는 바꾸기를 내놓지 않는다", async () => {
  const raw = "| a | b |\n|---|---|\n| 1 | 2 |";
  vi.spyOn(api, "source").mockResolvedValue({ text: raw });
  const source = "| a | n | b |\n|---|---|---|\n| 1 | 새값 | 2 |";
  vi.spyOn(api, "saveBlock").mockRejectedValue(new ApiError(409, "x", { message: "x", source, start: 3, end: 3 }));
  render(<Doc raw={raw} />);
  fireEvent.dblClick(screen.getByTestId("c3-1"));
  const area = await screen.findByLabelText("표 칸 고치기");
  fireEvent.input(area, { target: { value: "99" } });
  fireEvent.keyDown(area, { key: "Enter" });
  await screen.findByRole("alert");
  expect(screen.queryByText("내 글로 바꾸기")).toBeNull();
});

it("고치던 할 일이 완료되고 다음 구역에 똑같이 생기면 그 칸에 잇지 않는다", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const sec = (n: string, state: string) => `## ${n}\n\n| 항목 | 상태 |\n|---|---|\n| 확인 | ${state} |\n`;
  vi.spyOn(api, "source").mockResolvedValue({ text: sec("월", "대기") });
  const page = render(<Doc raw={sec("월", "대기")} />);
  fireEvent.dblClick(screen.getByTestId("c5-1"));
  fireEvent.input(await screen.findByLabelText("표 칸 고치기"), { target: { value: "월에 쓴 글" } });
  page.unmount();
  const now = sec("월", "완료") + "\n" + sec("화", "대기");
  vi.spyOn(api, "source").mockResolvedValue({ text: now });
  render(<Doc raw={now} />);
  fireEvent.dblClick(screen.getByTestId("c11-1"));
  const area = (await screen.findByLabelText("표 칸 고치기")) as HTMLTextAreaElement;
  expect(area.value).toBe("대기");
  fireEvent.keyDown(area, { key: "Escape" });
  expect(localStorage.getItem("mdedit:draft:v://t.md")).toContain("월에 쓴 글");
});

it("똑같은 빈 행이 이어져도 남겨 둔 글이 그 칸에 다시 열린다", async () => {
  const raw = "| 가 | 나 |\n|---|---|\n|  |  |\n|  |  |\n|  |  |\n|  |  |";
  vi.spyOn(api, "source").mockResolvedValue({ text: raw });
  render(<Doc raw={raw} />);
  const open = async (id: string) => {
    fireEvent.dblClick(screen.getByTestId(id));
    return (await screen.findByLabelText("표 칸 고치기")) as HTMLTextAreaElement;
  };
  const area = await open("c4-1");
  fireEvent.input(area, { target: { value: "쓴 글" } });
  fireEvent.keyDown(area, { key: "Escape" });
  const other = await open("c5-1");
  expect(other.value).toBe("");
  fireEvent.keyDown(other, { key: "Escape" });
  expect((await open("c4-1")).value).toBe("쓴 글");
});

it("화면이 옛 판이면 같은 줄에 똑같은 행이 있어도 열지 않고 새로 그린다", async () => {
  // 맨 위에 똑같은 모양의 구역이 붙어, B 행이 있던 줄에 A 행이 와 있다
  const now = TWINS.split("\n").slice(0, 6).join("\n") + "\n" + TWINS;
  expect(now.split("\n")[10]).toBe(TWINS.split("\n")[10]);
  vi.spyOn(api, "source").mockResolvedValue({ text: now });
  const peek = vi.spyOn(api, "peek").mockResolvedValue({ ...content, body: now });
  render(<Doc raw={TWINS} />);
  fireEvent.dblClick(screen.getByTestId("c11-1"));
  expect(await screen.findByText(/문서가 막 바뀌어/)).toBeInTheDocument();
  expect(peek).toHaveBeenCalled();
  expect(screen.queryByLabelText("표 칸 고치기")).toBeNull();
});

it("각주 묶음에서는 다른 각주를 여는 대신 열지 않는다", () => {
  const source = vi.spyOn(api, "source");
  const page = render(<Page />);
  const notes = document.createElement("section");
  notes.className = "footnotes";
  notes.innerHTML = '<ol><li><p data-line="1">첫 각주</p></li><li><p>둘째 각주</p></li></ol>';
  page.container.querySelector("[data-line]")!.parentElement!.append(notes);
  fireEvent.dblClick(screen.getByText("둘째 각주"));
  expect(source).not.toHaveBeenCalled();
});

async function tabFrom(id: string, now: string) {
  vi.spyOn(api, "source").mockResolvedValueOnce({ text: TWINS }).mockResolvedValue({ text: now });
  vi.spyOn(api, "saveBlock").mockResolvedValue({ file: { ...content, body: now, body_offset: 0 }, undo: "t" });
  render(<Doc raw={TWINS} />);
  fireEvent.dblClick(screen.getByTestId(id));
  const area = await screen.findByLabelText("표 칸 고치기");
  fireEvent.input(area, { target: { value: "완료" } });
  fireEvent.keyDown(area, { key: "Tab" });
}

it("Tab은 저장하고 옆 칸을 연다", async () => {
  const lines = TWINS.split("\n");
  lines[10] = "| 완료 | 대기 |";
  await tabFrom("c11-0", lines.join("\n"));
  await waitFor(() => expect(screen.getByTestId("c11-1").querySelector("textarea")).not.toBeNull());
});

it("고치는 사이 위에 같은 모양의 구역이 붙으면 Tab이 다른 구역의 칸을 열지 않는다", async () => {
  const lines = TWINS.split("\n");
  lines[10] = "| 완료 | 대기 |";
  await tabFrom("c11-0", [...TWINS.split("\n").slice(0, 6), ...lines].join("\n"));
  expect(await screen.findByText(/다음 칸은 열지 않았습니다/)).toBeInTheDocument();
  expect(screen.queryByLabelText("표 칸 고치기")).toBeNull();
});

it("본문 첫 줄이 공백으로 시작해도 연다", async () => {
  vi.spyOn(api, "source").mockResolvedValue({ text: "  첫 글\n\n다음" });
  render(<Doc raw={"첫 글\n\n다음"} />);
  fireEvent.dblClick(screen.getByText("다음"));
  expect(await screen.findByLabelText("문단 고치기")).toBeInTheDocument();
});

it("맨 위에 빈 줄이 늘어 줄 번호가 밀렸으면 열지 않는다", async () => {
  vi.spyOn(api, "source").mockResolvedValue({ text: "\n첫 글\n\n다음" });
  vi.spyOn(api, "peek").mockResolvedValue({ ...content, body: "첫 글\n\n다음", body_offset: 1 });
  render(<Doc raw={"첫 글\n\n다음"} />);
  fireEvent.dblClick(screen.getByText("다음"));
  expect(await screen.findByText(/문서가 막 바뀌어/)).toBeInTheDocument();
});

it("여는 사이 다른 칸을 눌러도 처음 누른 칸 하나만 열린다", async () => {
  vi.spyOn(api, "source").mockResolvedValue({ text: TWINS });
  const page = render(<Doc raw={TWINS} />);
  fireEvent.dblClick(screen.getByTestId("c11-1"));
  fireEvent.dblClick(screen.getByTestId("c5-0"));
  await screen.findByLabelText("표 칸 고치기");
  await new Promise((done) => setTimeout(done, 30));
  expect(page.container.querySelectorAll(".edit-host")).toHaveLength(1);
  expect(screen.getByTestId("c11-1").querySelector("textarea")).not.toBeNull();
});

it("BOM으로 시작하는 문서도 연다", async () => {
  // 서버는 끝의 U+0085는 떼고 앞의 BOM은 둔다
  vi.spyOn(api, "source").mockResolvedValue({ text: "\ufeff첫 글\n\n다음\u0085\n" });
  render(<Doc raw={"\ufeff첫 글\n\n다음"} />);
  fireEvent.dblClick(screen.getByText("다음"));
  expect(await screen.findByLabelText("문단 고치기")).toBeInTheDocument();
});

it("할 일 줄의 네모만 뒤집는다", () => {
  expect(toggleTask("- [ ] 글 [x]")).toBe("- [x] 글 [x]");
  expect(toggleTask("  1. [X] 글  ")).toBe("  1. [ ] 글  ");
  expect(toggleTask("> - [ ] 글\r")).toBe("> - [x] 글\r");
  expect(toggleTask("- 글 [ ] 뒤")).toBeNull();
});

it("고치는 중 다른 곳을 두 번 누르면, 고친 것이 없을 때만 옮겨 간다", async () => {
  render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  await screen.findByLabelText("문단 고치기");
  fireEvent.dblClick(screen.getByText("2"));
  const cell = (await screen.findByLabelText("표 칸 고치기")) as HTMLTextAreaElement;
  expect(document.querySelectorAll("textarea")).toHaveLength(1);
  fireEvent.input(cell, { target: { value: "20" } });
  fireEvent.dblClick(screen.getByText("글 하나"));
  expect(await screen.findByRole("alert")).toHaveTextContent("저장하거나 취소한 뒤");
  expect(cell.value).toBe("20");
  expect(screen.queryByLabelText("문단 고치기")).toBeNull();
});

it("줄을 짚을 수 없는 자리는 까닭을 말한다", async () => {
  render(<Page extra={<section className="footnotes"><p>각주 글</p></section>} />);
  fireEvent.dblClick(screen.getByText("각주 글"));
  expect(await screen.findByText(/여기서 고칠 수 없습니다/)).toBeInTheDocument();
});

it("목록에서 Enter를 치면 글머리를 이어 준다", () => {
  expect(nextBullet("- 하나")).toBe("- ");
  expect(nextBullet("    * 하나")).toBe("    * ");
  expect(nextBullet("9. 하나")).toBe("10. ");
  expect(nextBullet("- [x] 끝난 일")).toBe("- [ ] ");
  expect(nextBullet("- ")).toBe("");
  expect(nextBullet("- [ ] ")).toBe("");
  expect(nextBullet("이어진 글")).toBeNull();
  expect(nextBullet("**굵게** 시작")).toBeNull();
});

it("칸 밖에서 누른 ⌘S도 한 번 저장한다", async () => {
  const save = vi.spyOn(api, "saveBlock").mockResolvedValue({ file: content, undo: "t" });
  render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = await screen.findByLabelText("문단 고치기");
  fireEvent.input(area, { target: { value: "글 둘" } });
  fireEvent.keyDown(document.body, { key: "s", metaKey: true });
  fireEvent.keyDown(area, { key: "s", metaKey: true });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
});

it("저장 안 됨과 저장한 시각을 문서 위에 남긴다", async () => {
  vi.spyOn(api, "saveBlock").mockResolvedValue({ file: content, undo: "t" });
  render(<><SaveState path="v://a.md" /><Page /></>);
  expect(document.querySelector(".save-state")).toBeNull();
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = await screen.findByLabelText("문단 고치기");
  fireEvent.input(area, { target: { value: "글 둘" } });
  expect(await screen.findByText("저장 안 됨")).toBeInTheDocument();
  fireEvent.keyDown(area, { key: "Escape" });
  await waitFor(() => expect(screen.queryByLabelText("문단 고치기")).toBeNull());
  expect(screen.getByText("저장 안 됨")).toBeInTheDocument();
  fireEvent.click(screen.getByText("이어 쓰기"));
  fireEvent.keyDown(await screen.findByLabelText("문단 고치기"), { key: "Enter", metaKey: true });
  expect(await screen.findByText(/^\d\d:\d\d 저장됨$/)).toBeInTheDocument();
  expect(screen.queryByText("저장 안 됨")).toBeNull();
});

it("다른 문서에 쓰다 만 글이 있으면 알리고 그리로 보낸다", async () => {
  const page = render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  fireEvent.input(await screen.findByLabelText("문단 고치기"), { target: { value: "글 둘" } });
  page.unmount();
  const onOpen = vi.fn();
  const ref = { current: document.createElement("div") };
  const other = <EditLayer path="v://b.md" content={content} rendered="x" bodyRef={ref} onBusy={() => {}} onSaved={onSaved} onOpen={onOpen} />;
  const next = render(other);
  expect(screen.getByRole("status")).toHaveTextContent("「a.md」에 저장하지 않은 글이 있습니다");
  fireEvent.click(screen.getByText("그 문서 열기"));
  expect(onOpen).toHaveBeenCalledWith("v://a.md");
  fireEvent.click(screen.getByText("나중에"));
  next.unmount();
  render(other);
  expect(screen.queryByText(/저장하지 않은 글이 있습니다/)).toBeNull();
});
