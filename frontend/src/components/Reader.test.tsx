import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api, type FileContent } from "../lib/api";
import { Reader } from "./Reader";

const RAW = "첫 글\n\n둘째 글\n\n셋째 글";
const file = (body: string, mtime: number) =>
  ({ path: "v://r.md", body, body_offset: 0, mtime, size: 1, title: null, frontmatter: null }) as FileContent;

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("검색에서 넘어온 자리로는 한 번만 옮기고, 저장한 뒤에는 읽던 자리에 둔다", async () => {
  const seen: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element, o?: boolean | ScrollIntoViewOptions) {
    if (typeof o === "object" && o.behavior === "smooth") seen.push(this.textContent ?? "");
  };
  vi.spyOn(api, "file").mockResolvedValue(file(RAW, 1));
  vi.spyOn(api, "source").mockResolvedValue({ text: RAW });
  const page = render(<Reader path="v://r.md" scrollToLine={1} />);
  await waitFor(() => expect(seen).toEqual(["첫 글"]));

  vi.spyOn(api, "saveBlock").mockResolvedValue({ file: file(RAW.replace("셋째", "고친"), 2), undo: "t" });
  fireEvent.dblClick(screen.getByText("셋째 글"));
  const area = await screen.findByLabelText("문단 고치기");
  fireEvent.input(area, { target: { value: "고친 글" } });
  fireEvent.keyDown(area, { key: "Enter", metaKey: true });
  await screen.findByText("고친 글");
  await new Promise((done) => setTimeout(done, 100));
  expect(seen).toEqual(["첫 글"]);

  // 같은 문서의 다른 검색 결과를 누르면 옮긴다
  page.rerender(<Reader path="v://r.md" scrollToLine={3} />);
  await waitFor(() => expect(seen).toEqual(["첫 글", "둘째 글"]));
});

it("깨진 앞머리를 보이고 그 자리에서 통째로 고친다", async () => {
  const broken = "---\ntitle: [안 닫힘\ntags: 가\n---";
  const raw = `${broken}\n\n둘째 글`;
  vi.spyOn(api, "file").mockResolvedValue(file(raw, 1));
  vi.spyOn(api, "source").mockResolvedValue({ text: raw });
  const save = vi.spyOn(api, "saveBlock").mockResolvedValue({ file: file("둘째 글", 2), undo: "t" });
  const page = render(<Reader path="v://r.md" />);
  expect(await screen.findByText(/앞머리를 읽지 못해/)).toBeInTheDocument();
  const pre = page.container.querySelector(".body pre")!;
  expect(pre.textContent).toContain("title: [안 닫힘");
  fireEvent.dblClick(pre);
  const area = (await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement;
  expect(area.value).toBe(broken);
  fireEvent.input(area, { target: { value: "---\ntitle: 됨\n---" } });
  fireEvent.keyDown(area, { key: "Enter", metaKey: true });
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ start: 1, end: 4, new: "---\ntitle: 됨\n---" })));
  await waitFor(() => expect(screen.queryByText(/앞머리를 읽지 못해/)).toBeNull());
});

it("언어를 적은 코드 블록도 그 자리에서 고친다", async () => {
  const raw = "첫 글\n\n```python\nprice = 3\n```\n\n> ```js\n> let a\n> ```\n\n끝";
  vi.spyOn(api, "file").mockResolvedValue(file(raw, 1));
  vi.spyOn(api, "source").mockResolvedValue({ text: raw });
  const page = render(<Reader path="v://r.md" />);
  await screen.findByText("첫 글");
  const pres = page.container.querySelectorAll(".body pre");
  expect([...pres].map((p) => p.getAttribute("data-line"))).toEqual(["3", "7"]);
  fireEvent.dblClick(pres[0]);
  expect(((await screen.findByLabelText("문단 고치기")) as HTMLTextAreaElement).value).toBe("```python\nprice = 3\n```");
});

it("할 일 네모를 누르면 그 줄만 저장하고, 끝난 뒤에 바뀐다", async () => {
  const raw = "- [ ] 하나\n  - [ ] 안쪽\n- [x] 둘\n\n  이어진 글\n";
  vi.spyOn(api, "file").mockResolvedValue(file(raw, 1));
  vi.spyOn(api, "source").mockResolvedValue({ text: raw });
  const save = vi.spyOn(api, "saveBlock").mockResolvedValue({ file: file(raw.replace("- [ ] 안", "- [x] 안"), 2), undo: "t" });
  const page = render(<Reader path="v://r.md" />);
  await screen.findByText(/안쪽/);
  const boxes = () => [...page.container.querySelectorAll<HTMLInputElement>(".body input")];
  expect(boxes().map((b) => b.checked)).toEqual([false, false, true]);
  fireEvent.click(boxes()[1]);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ path: "v://r.md", start: 2, end: 2, base: raw, new: "  - [x] 안쪽" }));
  await waitFor(() => expect(boxes().map((b) => b.checked)).toEqual([false, true, true]));
  expect(screen.getByText("되돌리기")).toBeInTheDocument();
});
