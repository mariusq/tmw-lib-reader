import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LibraryShell } from "./LibraryShell";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });

const book = { id: 1, effectiveTitle: "灯台", effectiveCreator: "Author", isAvailable: true, isFinished: false };
const nothing = { title: null, creator: null, seriesName: null, volumeLabel: null, coverPath: null, notes: null };
const details = { book: { id: 1, filePath: "x.epub", parentFolderPath: "", fileName: "x.epub", fileSize: 1, modifiedTime: 1, extractionStatus: "ok" }, effectiveTitle: "灯台", effectiveCreator: "Author", effectiveSeries: "", effectiveVolume: "", effectiveCoverPath: null, overrideValues: nothing, tags: [] };
const report = {
  id: 5, kind: "full", tool: "claude", model: "", effort: "", createdAt: 1, outdated: false, definitions: {},
  genres: [{ id: 7, name: "Mystery", reason: "A case.", addedByAi: false }],
  report: { difficulty: 5, difficultyNote: "Fine.", domains: [], words: [], names: [], characters: 1, distinctWords: 1, averageSentence: 1, leftOut: 0 },
};
const browses = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "browse_books");
const back = () => fireEvent.click(screen.getAllByRole("button", { name: "Back" }).slice(-1)[0]);
const forward = () => fireEvent.click(screen.getAllByRole("button", { name: "Forward" }).slice(-1)[0]);

beforeEach(() => {
  localStorage.setItem("tmw-interface-language", "en");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.mocked(invoke).mockReset().mockImplementation(async (command, args) => {
    if (command === "get_reading_activity") return { enabled: true, days: [], books: [], finished: 0 };
    if (command === "browse_books") return (args as { request: { genreId?: number } }).request.genreId ? [{ ...book, id: 2, effectiveTitle: "Other mystery" }] : [book];
    if (command === "get_book_details") return details;
    if (command === "list_ai_reports") return [report];
    if (command === "list_ai_genres") return [[7, "Mystery"]];
    if (["get_folder_group", "ai_job_status"].includes(command)) return null;
    return [];
  });
});
afterEach(() => { localStorage.clear(); vi.stubGlobal("scrollY", 0); });

it("returns from a genre to the open report, and forward again", async () => {
  render(<LibraryShell />);
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Browse full library" }));
  vi.stubGlobal("scrollY", 640);
  fireEvent.click(await screen.findByRole("heading", { name: "灯台" }));
  fireEvent.scroll(window);
  fireEvent.click(await screen.findByRole("button", { name: "Open report" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(screen.getAllByRole("button", { name: "Mystery" }).find((button) => dialog.contains(button))!);
  expect(await screen.findByRole("heading", { name: "Other mystery" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const loaded = browses().length;
  back();
  expect(await screen.findByRole("dialog", { name: "AI report: 灯台" })).toBeInTheDocument();
  // The list behind it comes back as it was, without loading again.
  await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 640, behavior: "instant" }));
  expect(browses()).toHaveLength(loaded);
  forward();
  expect(await screen.findByRole("heading", { name: "Other mystery" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Filter by genre" })).toHaveValue("7");
  fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
  await screen.findByRole("dialog");
  back();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("complementary", { name: "Book details" })).toBeInTheDocument();
  fireEvent.mouseUp(window, { button: 3 });
  expect(screen.queryByRole("complementary", { name: "Book details" })).not.toBeInTheDocument();
});

it("shows all books by an author from a card, and returns", async () => {
  render(<LibraryShell />);
  fireEvent.click(screen.getByRole("button", { name: "Browse full library" }));
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "灯" } });
  await waitFor(() => expect(browses().slice(-1)[0][1]).toMatchObject({ request: { query: "灯" } }));
  fireEvent.click(await screen.findByRole("button", { name: "Show all books by Author" }));
  await waitFor(() => expect(browses().slice(-1)[0][1]).toMatchObject({ request: { author: "Author", query: "" } }));
  expect(screen.queryByRole("complementary", { name: "Book details" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove filter: Author" })).toBeInTheDocument();
  back();
  expect(screen.getByRole("searchbox")).toHaveValue("灯");
  expect(screen.queryByRole("button", { name: "Remove filter: Author" })).not.toBeInTheDocument();
});

it("treats closing a book as going back and asks before dropping corrections", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<LibraryShell />);
  fireEvent.click(screen.getByRole("button", { name: "Browse full library" }));
  fireEvent.click(await screen.findByRole("heading", { name: "灯台" }));
  fireEvent.change(await screen.findByLabelText(/^Title/, { selector: "input" }), { target: { value: "New" } });
  back();
  expect(confirm).toHaveBeenCalled();
  expect(screen.getByRole("complementary", { name: "Book details" })).toBeInTheDocument();
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Close details" }));
  expect(screen.queryByRole("complementary", { name: "Book details" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Forward" })).toBeEnabled();
  back();
  expect(screen.getByRole("button", { name: "Browse full library" })).toBeInTheDocument();
  confirm.mockRestore();
});

it("makes one step of a search being typed", async () => {
  render(<LibraryShell />);
  fireEvent.click(screen.getByRole("button", { name: "Browse full library" }));
  for (const value of ["a", "ab"]) {
    fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
    await waitFor(() => expect(browses().slice(-1)[0][1]).toMatchObject({ request: { query: value } }));
  }
  back();
  expect(screen.getByRole("searchbox")).toHaveValue("");
});
