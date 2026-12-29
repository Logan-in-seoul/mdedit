import { useRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api, ApiError, type FileContent } from "../lib/api";
import { EditLayer } from "./EditLayer";

const RAW = "---\na: 1\n---\n\n글 하나\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |";
const body = RAW.split("\n").slice(4).join("\n");
const content = { path: "v://a.md", body, body_offset: 4, mtime: 1, size: 1, title: null, frontmatter: null } as FileContent;
const onSaved = vi.fn(async () => {});

function Page() {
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
  localStorage.setItem("mdedit:draft:v://a.md", JSON.stringify([{ target: { kind: "block", start: 5, end: 5, old: "글 하나" }, value: long, near: ["---", "| 가 | 나 |"] }]));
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
  const kept = { target: { kind: "block", start: 5, end: 5, old: "글 하나" }, value: "길게 쓴 초안", near: ["---", "| 가 | 나 |"] };
  localStorage.setItem("mdedit:draft:v://a.md", JSON.stringify([kept]));
  render(<Page />);
  fireEvent.dblClick(screen.getByText("2"));
  const area = await screen.findByLabelText("표 칸 고치기");
  fireEvent.input(area, { target: { value: "다른 글" } });
  expect(localStorage.getItem("mdedit:draft:v://a.md")).toContain("길게 쓴 초안");
  fireEvent.keyDown(area, { key: "Escape" });
  expect(JSON.parse(localStorage.getItem("mdedit:draft:v://a.md")!)).toEqual([kept]);
});

it("Esc로 닫아도 쓴 글을 되살릴 수 있다", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  render(<Page />);
  fireEvent.dblClick(screen.getByText("글 하나"));
  const area = await screen.findByLabelText("문단 고치기");
  fireEvent.input(area, { target: { value: "길게 쓴 글" } });
  fireEvent.keyDown(area, { key: "Escape" });
  fireEvent.click(await screen.findByText("되살리기"));
  expect(((await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement).value).toBe("길게 쓴 글");
});
