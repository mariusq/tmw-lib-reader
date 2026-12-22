import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AiReportSection, type Report } from "./AiReport";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const word = (text: string, reading: string, domains: string[], count: number, checkReading = false) => ({ word: text, reading, domains, count, forms: [text], checkReading });
const report = (id: number, kind: "quick" | "full", difficulty: number): Report => ({
  id, kind, tool: "claude", model: "claude-sonnet-5-6", effort: "", createdAt: 1_797_000_000 + id, outdated: false,
  genres: [{ id: 7, name: "Mystery", reason: "A case drives the story.", addedByAi: false }],
  definitions: kind === "full" ? { no: { 灯台: "fyrtårn" } } : {},
  report: {
    difficulty, difficultyNote: "Easy dialogue.", domains: ["Sea", "School"],
    words: kind === "full" ? [word("灯台", "とうだい", ["Sea"], 9), word("船", "せん", ["Sea"], 4, true), word("教室", "きょうしつ", ["School"], 5)] : [],
    names: kind === "full" ? [{ name: "水瀬 灯", reading: "", role: "Narrator", spoiler: "Hidden fact", count: 3 }] : [],
    characters: 88_400, distinctWords: 6_120, averageSentence: 24, leftOut: 2,
  },
});
let reports: Report[];
let analyze: () => Promise<unknown>;
let running: unknown;
let progress: unknown;
let used: unknown;
const tools = [{ id: "codex", label: "ChatGPT (Codex)", installed: true, models: [{ id: "", label: "Default", efforts: ["low"] }] }];

beforeEach(() => {
  localStorage.clear();
  reports = [];
  running = null;
  progress = null;
  used = null;
  analyze = async () => { reports = [report(3, "full", 6), ...reports]; };
  vi.mocked(invoke).mockReset().mockImplementation(async (command, options) => {
    const id = (options as { reportId?: number } | undefined)?.reportId;
    if (command === "list_ai_reports") return reports;
    if (command === "ai_job_status") { const once = used; used = null; return { running, progress, failed: null, used: once }; }
    if (command === "list_ai_tools") return tools;
    if (command === "analyze_book") return analyze();
    if (command === "ai_word_sentences") return ["古い灯台が見えた。"];
    if (command === "delete_ai_report") reports = reports.filter((item) => item.id !== id);
    if (command === "move_ai_report_to_top") reports = [...reports.filter((item) => item.id === id), ...reports.filter((item) => item.id !== id)];
    return null;
  });
});
const show = (onGenre = vi.fn()) => { render(<AiReportSection bookId={1} title="放課後の灯台" onChanged={vi.fn()} onGenre={onGenre} />); return onGenre; };

it("sends a book only after a report type is chosen", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Analyze with AI" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Full report" })).toBeEnabled());
  expect(invoke).not.toHaveBeenCalledWith("analyze_book", expect.anything());
  expect(within(screen.getByLabelText(/Definition language/)).getAllByRole("option").map((option) => option.textContent)).toEqual(["English", "Japanese (monolingual)", "Norwegian"]);
  fireEvent.change(screen.getByLabelText(/Definition language/), { target: { value: "no" } });
  expect(localStorage.getItem("tmw-ai-definition-language")).toBe("no");
  fireEvent.click(screen.getByRole("button", { name: "Full report" }));
  expect(await screen.findByRole("button", { name: "Open report" })).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("analyze_book", { bookId: 1, kind: "full", language: "no", tool: "codex", model: "", effort: "" });
});

it("shows the tokens a finished report used, once", async () => {
  reports = [report(1, "quick", 6)];
  used = { total: 45_210, input: 41_000, output: 4_210 };
  const view = render(<AiReportSection bookId={1} title="t" onChanged={vi.fn()} />);
  expect(await screen.findByText("This report used 45,210 tokens (41,000 read, 4,210 written).")).toBeInTheDocument();
  view.unmount();
  show();
  await screen.findByRole("button", { name: "Open report" });
  expect(screen.queryByText(/tokens/)).not.toBeInTheDocument();
  used = { total: 900, input: null, output: null };
  expect(await screen.findByText("This report used 900 tokens.", undefined, { timeout: 2_500 })).toBeInTheDocument();
});

it("shows live progress of a running report", async () => {
  running = { bookId: 1, action: "full", startedAt: Date.now() / 1000 - 125 };
  progress = { steps: [{ seconds: 0, text: "Opening the book" }, { seconds: 64, text: "The AI is writing its answer" }], characters: 4_210, words: 37, quietSeconds: 2 };
  show();
  expect(await screen.findByText(/Full report in progress · 2:0\d/)).toBeInTheDocument();
  expect(within(screen.getByRole("list", { name: "Progress" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["0:00Opening the book", "1:04The AI is writing its answer"]);
  expect(screen.getByText("Received so far: 4,210 characters, 37 words of vocabulary")).toBeInTheDocument();
  expect(screen.getByText("Still running. Last activity 2 s ago.")).toBeInTheDocument();
  progress = { steps: [{ seconds: 5, text: "The AI is thinking" }], characters: 0, words: 0, quietSeconds: 75 };
  expect(await screen.findByText(/quiet for 1:15/, undefined, { timeout: 2_500 })).toBeInTheDocument();
});

it("shows errors and running jobs", async () => {
  analyze = async () => { throw "usage limit reached"; };
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Analyze with AI" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Quick report" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Quick report" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("usage limit reached");
  running = { bookId: 2, action: "full", startedAt: Date.now() / 1000 };
  expect(await screen.findByText(/in progress for another book/, undefined, { timeout: 2_500 })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(invoke).toHaveBeenCalledWith("cancel_ai_job");
});

it("filters by domain, shows sentences and definitions", async () => {
  reports = [report(1, "full", 6)];
  const onGenre = show();
  fireEvent.click(await screen.findByRole("button", { name: "Mystery" }));
  expect(onGenre).toHaveBeenCalledWith(7);
  fireEvent.click(screen.getByRole("button", { name: "Sea" }));
  const page = within(screen.getByRole("dialog"));
  expect(page.getByText("2 words")).toBeInTheDocument();
  expect(page.queryByRole("button", { name: "教室" })).not.toBeInTheDocument();
  expect(page.getByText("check reading")).toBeInTheDocument();
  expect(page.getByText("fyrtårn")).toBeInTheDocument();
  expect(page.getByText("None given")).toBeInTheDocument();
  expect(page.queryByLabelText("Definition language")).not.toBeInTheDocument();
  fireEvent.click(page.getByRole("button", { name: "灯台" }));
  expect(await page.findByRole("listitem")).toHaveTextContent("古い灯台が見えた。");
  fireEvent.click(page.getByRole("tab", { name: "Names" }));
  expect(page.queryByText("Hidden fact")).not.toBeInTheDocument();
  fireEvent.click(page.getByLabelText("Show spoilers"));
  expect(page.getByText("Hidden fact")).toBeInTheDocument();
});

it("keeps history that can be viewed, moved to the top and deleted", async () => {
  reports = [report(2, "full", 6), report(1, "quick", 4)];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "History (2)" }));
  const page = within(screen.getByRole("dialog"));
  fireEvent.click(page.getAllByRole("button", { name: "View" })[1]);
  expect(page.getByText(/older report/)).toBeInTheDocument();
  fireEvent.click(page.getByRole("tab", { name: "Vocabulary" }));
  expect(page.getByText(/This is a Quick report/)).toBeInTheDocument();
  fireEvent.click(page.getByRole("tab", { name: "History (2)" }));
  fireEvent.click(page.getByRole("button", { name: "Move to top" }));
  await waitFor(() => expect(page.getAllByRole("listitem")[0]).toHaveTextContent("Quick report"));
  fireEvent.click(page.getAllByRole("button", { name: "Delete" })[0]);
  expect(reports).toHaveLength(2);
  fireEvent.click(page.getByRole("button", { name: "Delete report" }));
  await waitFor(() => expect(page.getAllByRole("listitem")).toHaveLength(1));
  const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  fireEvent(window, escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("shows older reports without definitions", async () => {
  reports = [{ ...report(1, "full", 6), definitions: {} }];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Sea" }));
  expect(screen.getByText(/made without definitions/)).toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Definition" })).not.toBeInTheDocument();
});

it("says when a manga report is based on page images", async () => {
  const manga = report(1, "quick", 3);
  manga.report.pageImages = 3;
  manga.report.format = "manga";
  reports = [manga];
  show();
  expect(await screen.findByText(/Estimated from the first 3 pages/)).toBeInTheDocument();
  expect(screen.getByText("Manga")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open report" }));
  expect(screen.queryByText("Text facts")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Vocabulary" }));
  expect(screen.getByText(/no vocabulary or name list/)).toBeInTheDocument();
});
