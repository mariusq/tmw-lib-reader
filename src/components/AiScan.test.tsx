import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Scan } from "../lib/useAiScan";
import { AiScan, AiScanIndicator } from "./AiScan";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const tools = [{ id: "claude", label: "Claude", installed: true, models: [{ id: "", label: "Default", efforts: [] }, { id: "haiku", label: "Haiku 5.5", efforts: ["low"] }] }];
let scan: Scan | null;
let remaining: number;
const make = (values: Partial<Scan>): Scan => ({ active: false, target: 3, done: 0, failed: 0, startedAt: Date.now() / 1000 - 60, endedAt: null, stopping: false, problem: null, tokens: null, rows: [], ...values });
const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  localStorage.clear();
  scan = null;
  remaining = 17_000;
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    if (command === "list_ai_tools") return tools;
    if (command === "ai_scan_status") return { remaining, scan, current: scan?.active ? ["灯台 2", "海 1"].map((title) => ({ title, progress: { steps: [{ seconds: 0, text: "The AI is thinking" }], characters: 0, words: 0, quietSeconds: 4 } })) : [] };
    if (command === "start_ai_scan") scan = make({ active: true, done: 1, tokens: { total: 9_000, input: null, output: null } });
    return null;
  });
});

it("warns about overwriting before anything is started", async () => {
  render(<AiScan language="en" onOpenBook={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findByText("17,000 books have no report yet.")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Number of books" }), { target: { value: "3" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Scan 3 books…" })).toBeEnabled());
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "haiku" } });
  expect(screen.getByRole("combobox", { name: "Books at once" })).toHaveValue("3");
  fireEvent.change(screen.getByRole("combobox", { name: "Books at once" }), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan 3 books…" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("This overwrites the details of up to 3 books");
  expect(calls("start_ai_scan")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Scan 3 books…" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and overwrite" }));
  expect(invoke).toHaveBeenCalledWith("start_ai_scan", { count: 3, atOnce: 2, byFolder: false, keepWhenUnsure: false, tool: "claude", model: "haiku", effort: "" });
  expect(await screen.findByText(/1 of 3 books done · 1:0\d · 9,000 tokens/)).toBeInTheDocument();
  expect(screen.getByText("About 2 minutes left")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Books being scanned" })).toHaveTextContent(/灯台 2.*海 1/);
  fireEvent.click(await screen.findByRole("button", { name: "Stop after these books" }));
  expect(invoke).toHaveBeenCalledWith("stop_ai_scan", { now: false });
});

it("refuses impossible numbers", async () => {
  render(<AiScan language="en" onOpenBook={vi.fn()} onChanged={vi.fn()} />);
  await screen.findByText(/no report yet/);
  for (const value of ["", "0", "1.5", "1001"]) {
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value } });
    expect(screen.getByRole("button", { name: /^Scan/ })).toBeDisabled();
  }
});

it("lists what changed and undoes it after asking", async () => {
  scan = make({
    done: 2, failed: 1, problem: "usage limit reached",
    rows: [
      { bookId: 4, title: "灯台 1", changes: [{ field: "title", before: "01", after: "灯台 1" }, { field: "volumeLabel", before: "", after: "1" }], unsure: true, error: null, undone: false },
      { bookId: 5, title: "x.epub", changes: [], unsure: false, error: "damaged", undone: false },
    ],
  });
  const onOpenBook = vi.fn(), onChanged = vi.fn();
  render(<AiScan language="en" onOpenBook={onOpenBook} onChanged={onChanged} />);
  expect(await screen.findByText("01 → 灯台 1")).toBeInTheDocument();
  expect(screen.getByText("none → 1")).toBeInTheDocument();
  expect(screen.getByText("AI was unsure")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("usage limit reached");
  fireEvent.click(screen.getByRole("button", { name: "灯台 1" }));
  expect(onOpenBook).toHaveBeenCalledWith(4);
  fireEvent.click(screen.getByRole("button", { name: "Undo all changes" }));
  expect(calls("undo_ai_scan")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(calls("undo_ai_scan")).toHaveLength(1);
});

it("shows a running scan in the sidebar", async () => {
  scan = make({ active: true, done: 2 });
  const onOpen = vi.fn(), onBook = vi.fn();
  render(<AiScanIndicator language="en" onOpen={onOpen} onBook={onBook} />);
  fireEvent.click(await screen.findByRole("button", { name: "AI scan · 2 / 3" }));
  expect(onOpen).toHaveBeenCalled();
  expect(onBook).toHaveBeenCalledTimes(1);
});
