import { useRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { FindBar } from "./FindBar";

function Page() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={ref}>
        <p>상자 하나</p>
        <p>상자 둘, 상자 셋</p>
      </div>
      <FindBar bodyRef={ref} rendered="x" seed={null} />
    </>
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

it("Ctrl+F로 열어 세고, Enter와 Shift+Enter로 돌고, Esc로 닫는다", async () => {
  render(<Page />);
  fireEvent.keyDown(window, { key: "f", ctrlKey: true });
  const input = await screen.findByLabelText("이 문서에서 찾기");
  await waitFor(() => expect(input).toHaveFocus());
  fireEvent.change(input, { target: { value: "상자" } });
  expect(screen.getByText("1/3")).toBeInTheDocument();
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(screen.getByText("3/3")).toBeInTheDocument();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByText("1/3")).toBeInTheDocument();
  fireEvent.change(input, { target: { value: "없는 말" } });
  expect(screen.getByText("없음")).toBeInTheDocument();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("search")).toBeNull();
});
