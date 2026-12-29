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
