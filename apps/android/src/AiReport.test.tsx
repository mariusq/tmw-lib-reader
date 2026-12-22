import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import Catalog from "./Catalog";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./SavedPassages", () => ({ default: () => null }));
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
vi.stubGlobal("scrollTo", vi.fn());
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); history.replaceState(null, ""); vi.resetAllMocks(); });

const word = (name: string, reading: string, domains: string[], count: number) => ({ word: name, reading, domains, count, checkReading: name === "船" });
const saved = {
  kind: "full", tool: "claude", model: "m", createdAt: 1, outdated: false,
  genres: [{ name: "Mystery", reason: "A case." }],
  definitions: { en: { 船: "ship", 猫: "cat" } },
  report: {
    difficulty: 6, difficultyNote: "Hard narration.", domains: ["Sea"], words: [word("船", "ふね", ["Sea"], 3), word("猫", "ねこ", ["General"], 9)],
    names: [{ name: "灯", reading: "あかり", role: "The narrator", spoiler: "She did it.", count: 4 }],
    characters: 1000, distinctWords: 50, averageSentence: 20, pageImages: 0,
  },
};

it("reads a saved report offline, hides spoilers and filters the library by genre", async () => {
  history.replaceState({ tmwTab: "library" }, "");
  localStorage.setItem("tmw-show-covers", "false");
  const book = { ns: "pc", id: "one", title: "灯台", creator: "Author", series: "", volume: "", bytes: 10, available: true, deleted: false, ai: { difficulty: 6, genres: ["Mystery"] } };
  vi.mocked(invoke).mockImplementation(async (_, payload) => {
    const args = (payload as { args: Record<string, unknown> }).args;
    if (args.action === "browse") return { items: args.recent ? [] : [book, { ...book, id: "two", title: "No report", ai: undefined }], ns: "pc", namespaces: ["pc"], genres: ["Mystery"], next: null };
    if (args.action === "cacheSettings") return { budget: 1, usage: 0 };
    if (args.action === "aiReport") return saved;
    return {};
  });
  render(<Catalog onOpen={vi.fn()} />);
  expect(await screen.findByText("Difficulty 6/10 · Mystery")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "AI report" }));
  const page = within(await screen.findByRole("dialog", { name: "AI report: 灯台" }));
  expect(await page.findByText("Hard narration.")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("mobile_storage", { args: { action: "aiReport", ns: "pc", id: "one" } });

  fireEvent.click(page.getByRole("button", { name: "Sea" }));
  expect(page.getByText("ship")).toBeTruthy();
  expect(page.queryByText("cat")).toBeNull();
  fireEvent.change(page.getByLabelText("Domain"), { target: { value: "" } });
  expect(page.getAllByRole("listitem").map((item) => item.textContent?.[0])).toEqual(["猫", "船"]);
  fireEvent.change(page.getByLabelText("Search words"), { target: { value: "ship" } });
  expect(page.getByText("1 word")).toBeTruthy();

  fireEvent.click(page.getByRole("tab", { name: "Names (1)" }));
  expect(page.queryByText("She did it.")).toBeNull();
  fireEvent.click(page.getByLabelText("Show spoilers"));
  expect(page.getByText("She did it.")).toBeTruthy();

  fireEvent.click(page.getByRole("tab", { name: "Overview" }));
  fireEvent.click(page.getByRole("button", { name: "Mystery" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("mobile_storage", { args: expect.objectContaining({ action: "browse", genre: "Mystery" }) }));
  expect(screen.getByText("Genre: Mystery")).toBeTruthy();
});

it("starts a report on the PC, follows it over a lost connection and shows it", async () => {
  localStorage.setItem("tmw-show-covers", "false");
  const book = { ns: "pc", id: "one", title: "灯台", creator: "", series: "", volume: "", bytes: 10, available: true, deleted: false };
  let phase: "idle" | "running" | "offline" | "done" = "idle";
  const calls: string[] = [];
  vi.mocked(invoke).mockImplementation(async (_, payload) => {
    const args = (payload as { args: Record<string, unknown> }).args;
    if (args.action === "browse") return { items: args.recent ? [] : [phase === "done" ? { ...book, ai: { difficulty: 6, genres: [] } } : book], ns: "pc", namespaces: ["pc"], next: null };
    if (args.action === "cacheSettings") return { budget: 1, usage: 0 };
    if (args.action === "aiReport") return saved;
    if (args.action === "aiReportSync") { calls.push("sync"); return {}; }
    if (args.action !== "ai") return {};
    const request = args.request as Record<string, unknown>;
    if (request.action === "report") { calls.push(`${request.kind} ${request.language}`); phase = "running"; return {}; }
    if (phase === "offline") throw "PC unavailable.";
    return { running: phase === "running" ? { thisBook: true, kind: "full", seconds: 65 } : null, failed: null,
      progress: phase === "running" ? { steps: [{ seconds: 3, text: "Sent" }], characters: 1200, words: 4 } : null };
  });
  render(<Catalog onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Make AI report" }));
  const page = within(await screen.findByRole("dialog", { name: "AI report: 灯台" }));
  fireEvent.change(page.getByLabelText(/Definition language/), { target: { value: "ja" } });
  vi.useFakeTimers();
  const later = () => act(async () => { await vi.advanceTimersByTimeAsync(2100); });
  await act(async () => { fireEvent.click(page.getByRole("button", { name: "Full report" })); });
  await later();
  expect(calls).toEqual(["full ja"]);
  expect(page.getByText(/Full report in progress on the PC · 1:05/)).toBeTruthy();
  expect(page.getByText(/4 words of vocabulary/)).toBeTruthy();
  phase = "offline";
  await later();
  expect(page.getByRole("alert").textContent).toContain("PC unavailable");
  phase = "done";
  await later();
  expect(calls).toEqual(["full ja", "sync"]);
  expect(page.getByText("Hard narration.")).toBeTruthy();
  expect(page.queryByRole("alert")).toBeNull();
});
