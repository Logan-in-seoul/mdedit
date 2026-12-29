import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { STAR_EVENT, StarButton } from "./StarButton";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, "starred").mockResolvedValue({ paths: [] });
});

it("누르면 별표를 걸고 목록에 알린다", async () => {
  const star = vi.spyOn(api, "star").mockResolvedValue({ ok: true });
  const heard = vi.fn();
  window.addEventListener(STAR_EVENT, heard);
  render(<StarButton path="v://a.md" />);
  await waitFor(() => expect(screen.getByRole("button")).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "별표" }));
  expect(star).toHaveBeenCalledWith("v://a.md");
  expect(screen.getByRole("button", { name: "별표 해제" })).toBeInTheDocument();
  await waitFor(() => expect(heard).toHaveBeenCalledOnce());
  window.removeEventListener(STAR_EVENT, heard);
});

it("서버가 거절하면 원래대로 돌아간다", async () => {
  vi.spyOn(api, "star").mockRejectedValue(new Error("x"));
  render(<StarButton path="v://a.md" />);
  await waitFor(() => expect(screen.getByRole("button")).toBeEnabled());
  await userEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(screen.getByRole("button", { name: "별표" })).toBeInTheDocument());
});
