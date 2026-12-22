import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExtraCopies, type CopyStatus } from "./ExtraCopies";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const empty: CopyStatus = { phase: "", done: 0, total: 0, analyzed: 0, books: 0, extra: 0, bytes: 0, doubtful: 0, deleted: 0, deletedBytes: 0, failed: [], problem: null };
const ready: CopyStatus = { ...empty, phase: "ready", analyzed: 72, books: 1, extra: 2, bytes: 3_500_000, doubtful: 4 };
const copy = (bookId: number, path: string, used = false) => ({ bookId, title: "灯台", author: "A", path, size: 1_000_000, used });
let status: CopyStatus;
const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  status = empty;
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    if (command === "extra_copies_status") return status;
    if (command === "list_extra_copies") return [{ kept: [copy(1, "F:\\a.epub", true)], extra: [copy(2, "F:\\b.epub"), copy(3, "F:\\c.epub")] }];
    if (command === "find_extra_copies") status = ready;
    if (command === "delete_extra_copies") status = { ...ready, phase: "deleting", done: 1, total: 2 };
    return null;
  });
});
afterEach(() => vi.useRealTimers());

it("checks first, asks, and only then deletes", async () => {
  const onChanged = vi.fn();
  render(<ExtraCopies language="en" onChanged={onChanged} />);
  fireEvent.click(await screen.findByRole("button", { name: "Find duplicates" }));
  expect(await screen.findByText("2 extra copies of 1 book, 3.5 MB")).toBeInTheDocument();
  expect(screen.getByText(/^4 more have the same details/)).toBeInTheDocument();
  expect(screen.getByText("Compared 72 analyzed books.")).toBeInTheDocument();
  expect((await screen.findByText("F:\\a.epub")).closest("p")).toHaveTextContent(/^Keep.*in use$/);
  expect(screen.getByText("F:\\b.epub").closest("p")).toHaveTextContent(/^Delete/);

  fireEvent.click(screen.getByRole("button", { name: "Delete 2 extra copies…" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("This deletes 2 EPUB files (3.5 MB)");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls("delete_extra_copies")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Delete 2 extra copies…" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete them" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("delete_extra_copies", { count: 2 }));
  expect(await screen.findByText("Deleting extra copies: 1 / 2")).toBeInTheDocument();
  expect(onChanged).not.toHaveBeenCalled();
  status = { ...ready, phase: "deleted", deleted: 1, deletedBytes: 1_000_000, failed: [{ path: "F:\\c.epub", message: "The file has changed or is missing." }] };
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByText("Moved 1 extra copy to the Recycle Bin (1.0 MB).")).toBeInTheDocument();
  expect(screen.getByText("1 was not deleted")).toBeInTheDocument();
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("offers no deletion when there is nothing to delete", async () => {
  status = { ...ready, books: 0, extra: 0, bytes: 0 };
  render(<ExtraCopies language="en" onChanged={vi.fn()} />);
  expect(await screen.findByText("No extra copies found.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
});
