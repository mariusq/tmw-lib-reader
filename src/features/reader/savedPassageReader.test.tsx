import { localDay } from "../../../packages/reader-core/readingActivity";
import { cleanup, fireEvent, render, screen, waitFor, act, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { EpubReader } from "./EpubReader";

const mock = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  display: vi.fn(async () => {}),
  next: vi.fn(async () => {}),
  prev: vi.fn(async () => {}),
  location: {} as object,
  getRange: vi.fn(),
  sections: [] as Array<{ index: number; href: string; url: string; linear: boolean; html: string }>,
  toc: [{ label: "Chapter two", href: "two.xhtml" }],
  contents: [] as Array<{ document: Document; cfiFromRange: (range: Range) => string }>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
  Channel: class { onmessage = () => {}; },
}));
vi.mock("epubjs", () => ({
  default: () => ({
    opened: Promise.resolve(),
    loaded: { navigation: Promise.resolve({ toc: mock.toc }) },
    packaging: { metadata: {} },
    spine: { hooks: { content: { register: vi.fn() } }, spineItems: [{ index: 0, linear: "yes" }], get: (at: number | string) => mock.sections.find(section => section.index === at || section.href === at) ?? null },
    load: async (url: string) => new DOMParser().parseFromString(mock.sections.find(section => section.url === url)!.html, "text/html"),
    destroy: vi.fn(),
    renderTo: () => ({
      display: mock.display,
      next: mock.next,
      prev: mock.prev,
      currentLocation: () => mock.location,
      getRange: mock.getRange,
      on: (name: string, fn: (...args: unknown[]) => void) => {
        const previous = mock.listeners.get(name);
        mock.listeners.set(name, (...args) => { previous?.(...args); fn(...args); });
      },
      getContents: () => mock.contents,
      destroy: vi.fn(),
      themes: { default: vi.fn(), fontSize: vi.fn() },
    }),
  }),
}));
beforeEach(() => {
  mock.listeners.clear();
  mock.display.mockReset();
  mock.next.mockReset();
  mock.prev.mockReset();
  localStorage.clear();
  mock.contents = [];
  mock.sections = [];
  mock.toc = [{ label: "Chapter two", href: "two.xhtml" }];
  mock.location = {};
  mock.getRange.mockReset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "get_reader_book") return { id: 1, filePath: "read-only.epub", title: "物語" };
    if (command === "get_reader_position") return { locationCfi: null, token: "initial", accepted: true };
    if (command === "save_reader_position") return { locationCfi: null, token: "saved", accepted: true };
    if (command === "lookup_reader_text" || command === "lookup_dictionary")
      return {
        engineVersion: 1,
        target: { surface: "読んだ", lemma: "読む", reading: "よむ" },
        matchedSpan: { start: 2, end: 5 },
        groups: [{ term: "読む", reading: "よむ", matches: [{
          matchedSpan: { start: 2, end: 5 }, deinflectionDepth: 1,
          entry: { id: 1, term: "読む", reading: "よむ", glossary: ["to read"],
            rules: [], definitionTags: [], termTags: [], score: 0, sequence: 1, priority: 0,
            provenance: { source: "yomitan:JMdict", title: "JMdict", revision: "fixture" } },
        }] }],
      };
    if (command === "list_dictionaries") return [];
    return false;
  });
});
afterEach(cleanup);

it("does not write the rounded opening position or write again on close", async () => {
  mock.display.mockImplementationOnce(async () => {
    mock.listeners.get("relocated")?.({ start: { cfi: "epubcfi(/6/2)" } });
  });
  const { unmount } = render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  unmount();
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "save_reader_position" || command === "save_reading_location")).toBe(false);
});

it("follows the synced position on foreground refresh without writing when unchanged locally", async () => {
  let remote = false;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "get_reader_book") return { id: 1, filePath: "fixture.epub", title: "Fixture" };
    if (command === "get_reader_position") return { locationCfi: remote ? "epubcfi(/6/80)" : "epubcfi(/6/20)", token: remote ? "phone" : "initial", accepted: true };
    return false;
  });
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  remote = true;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(mock.display).toHaveBeenCalledWith("epubcfi(/6/80)");
  expect(screen.queryByText("Reading position updated on another device.")).toBeNull();
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "save_reader_position")).toBe(false);
});

it("ignores layout relocations and saves a deliberate backwards turn", async () => {
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  const relocate = (cfi: string) => mock.listeners.get("relocated")?.({ start: { cfi } });
  const writes = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "save_reader_position");
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    relocate("resize-cfi");
    fireEvent.click(screen.getByLabelText("Increase font size"));
    mock.listeners.get("rendered")?.();
    relocate("reflow-cfi");
  });
  expect(writes()).toHaveLength(0);
  mock.prev.mockImplementationOnce(async () => { relocate("earlier-cfi"); });
  fireEvent.click(screen.getByLabelText("Previous page"));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][1]).toEqual({ bookId: 1, locationCfi: "earlier-cfi", expectedToken: "initial" });
  await act(async () => { relocate("another-layout-cfi"); });
  expect(writes()).toHaveLength(1);
});

it("preserves local navigation across re-pagination and offers an explicit synced jump", async () => {
  let remote = false;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "get_reader_book") return { id: 1, filePath: "fixture.epub", title: "Fixture" };
    if (command === "get_reader_position") return { locationCfi: remote ? "phone-cfi" : "old-cfi", token: remote ? "phone" : "initial", accepted: true };
    if (command === "save_reader_position") return { locationCfi: (args as { locationCfi: string }).locationCfi, token: "local", accepted: true };
    return false;
  });
  mock.next.mockImplementationOnce(async () => {
    mock.listeners.get("relocated")?.({ start: { cfi: "local-cfi" } });
  });
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  fireEvent.click(screen.getByLabelText("Next page"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_reader_position", { bookId: 1, locationCfi: "local-cfi", expectedToken: "initial" }));
  fireEvent.click(screen.getByLabelText("Hide furigana"));
  await waitFor(() => expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "record_reader_open")).toHaveLength(2));
  remote = true;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(screen.getByText("Reading position updated on another device.")).toBeTruthy();
  expect(mock.display).not.toHaveBeenCalledWith("phone-cfi");
  await act(async () => { fireEvent.click(screen.getByText("Go to synced position")); });
  expect(mock.display).toHaveBeenCalledWith("phone-cfi");
  expect(screen.queryByText("Reading position updated on another device.")).toBeNull();
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "save_reader_position")).toHaveLength(1);
});

it("saves the clicked ruby-free sentence and precise CFI in one action", async () => {
  const source = document.implementation.createHTMLDocument();
  source.body.innerHTML = "<p>前。<ruby>本<rt>ほん</rt></ruby>を読んだ。</p>";
  const node = source.querySelector("p")!.lastChild as Text;
  const range = source.createRange();
  range.setStart(node, 2);
  Object.defineProperty(source, "caretRangeFromPoint", { value: () => range });
  const anchor = "epubcfi(/6/2!/4/2/3:2)";
  mock.contents = [{ document: source, cfiFromRange: () => anchor }];
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  await act(async () => {
    mock.listeners.get("rendered")?.();
    source
      .querySelector("p")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
  });
  const save = await screen.findByText("Save passage");
  await screen.findByText("to read");
  expect(invoke).toHaveBeenCalledWith("lookup_reader_text", {
    request: { text: "前。本を読んだ。", offset: 5 },
  });
  fireEvent.click(save);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("save_passage", {
      request: {
        bookId: 1,
        surface: "読んだ",
        headword: "読む",
        reading: "よむ",
        sentence: "本を読んだ。",
        note: "",
        locationCfi: anchor,
      },
    }),
  );
  expect(await screen.findByRole("status")).toHaveTextContent("Passage saved");
  fireEvent.pointerDown(screen.getByLabelText("Offline dictionary"));
  expect(screen.getByLabelText("Offline dictionary")).toBeInTheDocument();
  act(() => { source.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect(screen.queryByLabelText("Offline dictionary")).not.toBeInTheDocument();
});

it("opens a bookmark anchor instead of the normal resume position", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "get_reader_book"
      ? { id: 1, filePath: "book.epub", title: "Book" }
      : command === "get_reader_position"
        ? { locationCfi: "resume-cfi", token: "initial", accepted: true }
        : command === "list_dictionaries"
          ? []
          : false,
  );
  render(<EpubReader bookId={1} initialCfi="bookmark-cfi" onClose={vi.fn()} />);
  await waitFor(() => expect(mock.display).toHaveBeenCalledWith("bookmark-cfi"));
});

it("records one encounter with portable dictionary identity and leaves manual queries unanchored", async () => {
  const source = document.implementation.createHTMLDocument();
  source.body.innerHTML = "<p>本を読んだ。</p>";
  const node = source.querySelector("p")!.firstChild as Text;
  const range = source.createRange();
  range.setStart(node, 3);
  Object.defineProperty(source, "caretRangeFromPoint", { value: () => range });
  const cfi = "epubcfi(/6/2!/4/2/1:3)";
  mock.contents = [{ document: source, cfiFromRange: () => cfi }];
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command === "record_lookup_history") return 2;
    return original(command, args, options);
  });
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  await act(async () => {
    mock.listeners.get("rendered")?.();
    source
      .querySelector("p")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
  });
  expect(await screen.findByText(/Looked up 2 times/)).toBeVisible();
  const records = () =>
    vi.mocked(invoke).mock.calls.filter(([command]) => command === "record_lookup_history");
  expect(records()).toHaveLength(1);
  expect(records()[0][1]).toEqual({
    request: {
      activityDay: localDay(new Date()),
      surface: "読んだ",
      entryId: null, headword: "読む", reading: "よむ", dictionaryId: "yomitan:JMdict:fixture",
      bookId: 1,
      locationCfi: cfi,
      sentence: "本を読んだ。",
    },
  });
  // Query is still the surface form; retry the editable dictionary with a headword.
  const input = screen.getByDisplayValue("読んだ");
  fireEvent.change(input, { target: { value: "読む" } });
  fireEvent.click(screen.getByText("Look up"));
  await waitFor(() => expect(records()).toHaveLength(2));
  expect(records()[1][1]).toEqual({
    request: { activityDay: localDay(new Date()), surface: "読む", entryId: null, headword: "読む", reading: "よむ", dictionaryId: "yomitan:JMdict:fixture", bookId: null, locationCfi: "", sentence: "" },
  });
  expect(screen.queryByText("Save passage")).not.toBeInTheDocument();
});

it("shows the import prompt without fallback or history when no source is enabled", async () => {
  const source = document.implementation.createHTMLDocument();
  source.body.innerHTML = "<p>本を読んだ。</p>";
  const range = source.createRange();
  range.setStart(source.querySelector("p")!.firstChild!, 3);
  Object.defineProperty(source, "caretRangeFromPoint", { value: () => range });
  mock.contents = [{ document: source, cfiFromRange: () => "epubcfi(/6/2!/4/2/1:3)" }];
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command === "lookup_reader_text") throw new Error("Import a local Yomitan dictionary ZIP or enable a dictionary in Manage dictionaries.");
    return original(command, args, options);
  });
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  await act(async () => {
    mock.listeners.get("rendered")?.();
    source.querySelector("p")!.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
  });
  expect(await screen.findByText(/Import a local Yomitan dictionary ZIP/)).toBeVisible();
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "lookup_dictionary" || command === "record_lookup_history" || command === "ensure_bundled_dictionary")).toBe(false);
});

it("reopens at the same CFI and peeks from the iframe without saving progress", async () => {
  localStorage.setItem("tmw-reader-hide-furigana", "true");
  const source = document.implementation.createHTMLDocument();
  mock.contents = [{ document: source, cfiFromRange: () => "" }];
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await screen.findByText("Chapter two");
  act(() => mock.listeners.get("relocated")?.({ start: { cfi: "original" } }));
  fireEvent.change(screen.getByLabelText("Typeface"), { target: { value: "mincho" } });
  await waitFor(() => expect(mock.display).toHaveBeenCalledWith("original"));
  expect(localStorage.getItem("tmw-reader-font")).toBe("mincho");
  act(() => mock.listeners.get("keydown")?.(new KeyboardEvent("keydown", { key: "r" })));
  expect(source.documentElement.hasAttribute("data-tmw-peek")).toBe(true);
  fireEvent.keyUp(window, { key: "r" });
  expect(source.documentElement.hasAttribute("data-tmw-peek")).toBe(false);
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "save_reader_position")).toBe(false);
});

it("returns after a chapter jump and exits fullscreen before closing", async () => {
  const close = vi.fn();
  render(<EpubReader bookId={1} onClose={close} />);
  const chapter = await screen.findByText("Chapter two");
  const relocate = (cfi: string) => mock.listeners.get("relocated")?.({ start: { cfi } });
  act(() => relocate("original"));
  mock.display.mockImplementationOnce(async () => { relocate("chapter"); });
  fireEvent.keyDown(window, { key: "t" });
  expect(chapter.closest("details")?.open).toBe(true);
  fireEvent.click(chapter);
  await screen.findByText("Jump back");
  fireEvent.keyDown(window, { key: "j" });
  expect(mock.display).toHaveBeenLastCalledWith("original");
  fireEvent.keyDown(window, { key: "F11" });
  expect(screen.getByText("Exit fullscreen")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "d" });
  fireEvent.keyDown(screen.getByLabelText("Offline dictionary").querySelector("input")!, { key: "PageDown" });
  expect(mock.next).not.toHaveBeenCalled();
});

it("streams an analysis of the clicked sentence, keeps it for the same word and can retry", async () => {
  const source = document.implementation.createHTMLDocument();
  source.body.innerHTML = "<p>朝だ。</p><p>本を読んだ。寝た。</p>";
  const range = source.createRange();
  range.setStart(source.querySelectorAll("p")[1].firstChild!, 3);
  Object.defineProperty(source, "caretRangeFromPoint", { value: () => range });
  mock.contents = [{ document: source, cfiFromRange: () => "epubcfi(/6/2!/4/2/1:3)" }];
  const original = vi.mocked(invoke).getMockImplementation()!;
  let finish: (value: unknown) => void = () => {};
  let fail: (reason: unknown) => void = () => {};
  let channel: { onmessage: (piece: string | null) => void };
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command !== "analyze_sentence") return original(command, args, options);
    channel = (args as unknown as { onText: typeof channel }).onText;
    return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  });
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("record_reader_open", { bookId: 1 }));
  const click = () => act(async () => {
    mock.listeners.get("rendered")?.();
    source.querySelectorAll("p")[1].dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
  });
  const requests = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "analyze_sentence");
  await click();
  await screen.findByRole("button", { name: /Analyze with AI/ });
  expect(requests()).toHaveLength(0);
  fireEvent.keyDown(screen.getByDisplayValue("読んだ"), { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][1]).toMatchObject({
    bookId: 1, word: "読んだ",
    passage: { before: ["朝だ。"], sentence: "本を読んだ。", after: ["寝た。"], offset: 2, furigana: [] },
  });
  await act(async () => { fail("usage limit reached"); });
  expect(screen.getByRole("alert")).toHaveTextContent("usage limit reached");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(requests()).toHaveLength(2));
  act(() => { channel.onmessage('{"translation":"(I) read a bo'); });
  expect(screen.getByText("(I) read a bo")).toBeVisible();
  act(() => { channel.onmessage(null); channel.onmessage('{"translation":"I read'); });
  expect(screen.getByText("I read")).toBeVisible();
  await act(async () => finish({
    analysis: { translation: "I read a book.", explanation: "A plain past sentence.", word: { form: "読む", reading: "よむ", type: "verb", meaning: "to read a book here" } },
    model: "claude-x", tokens: { total: 1200 },
  }));
  expect(screen.getByText("to read a book here")).toBeVisible();
  act(() => { source.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect(screen.queryByText("I read a book.")).not.toBeInTheDocument();
  await click();
  expect(await screen.findByText("I read a book.")).toBeVisible();
  expect(requests()).toHaveLength(2);
  // Follow-up questions carry the passage and the answers before them.
  const answers: Array<(value: unknown) => void> = [];
  const failures: Array<(reason: unknown) => void> = [];
  const asked: Array<Record<string, unknown>> = [];
  const earlier = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command !== "ask_about_sentence") return earlier(command, args, options);
    asked.push(args as Record<string, unknown>);
    channel = (args as unknown as { onText: typeof channel }).onText;
    return new Promise((resolve, reject) => { answers.push(resolve); failures.push(reject); });
  });
  const input = screen.getByLabelText("Question about this passage");
  fireEvent.change(input, { target: { value: "Why を?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toMatchObject({ word: "読んだ", passage: { sentence: "本を読んだ。" }, asked: { turns: [], question: "Why を?" } });
  act(() => { channel.onmessage('{"answer":"It marks the obj'); });
  expect(screen.getByText("It marks the obj")).toBeVisible();
  await act(async () => answers[0]({ analysis: "It marks the object.", model: "claude-x", tokens: { total: 300 } }));
  expect(screen.getByText(/1,500 tokens/)).toBeVisible();
  fireEvent.change(input, { target: { value: "And は?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  await act(async () => failures[1]("usage limit reached"));
  fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
  await waitFor(() => expect(asked).toHaveLength(3));
  expect(asked[2]).toMatchObject({ asked: { turns: [{ question: "Why を?", answer: "It marks the object." }], question: "And は?" } });
  await act(async () => failures[2]("Cancelled."));
  expect(screen.queryByText("And は?")).not.toBeInTheDocument();
  expect(screen.getByText("It marks the object.")).toBeVisible();
});

it("writes a recap only on a click, from the text before the page", async () => {
  const source = document.implementation.createHTMLDocument();
  source.body.innerHTML = "<p>朝だ。</p><p>秘密だ。</p>";
  const range = source.createRange();
  range.setStart(source.querySelectorAll("p")[1].firstChild!, 0);
  const original = vi.mocked(invoke).getMockImplementation()!;
  let finish: (value: unknown) => void = () => {};
  vi.mocked(invoke).mockImplementation(async (command, args, options) =>
    command === "story_so_far" ? new Promise(resolve => { finish = resolve; }) : original(command, args, options));
  const requests = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "story_so_far");
  const { unmount } = render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Story so far" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Story so far" }));
  // An unknown place could send later text, so nothing is sent.
  fireEvent.click(screen.getByRole("button", { name: /Write recap/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("nothing was sent");
  expect(requests()).toHaveLength(0);
  mock.location = { start: { index: 4, cfi: "epubcfi(/6/10!/4/4/1:0)" } };
  mock.getRange.mockReturnValue(range);
  fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][1]).toMatchObject({ bookId: 1, place: { spine: 4, text: "朝だ。" } });
  await act(async () => finish({ analysis: { recent: "It is morning.", story: ["Mio woke up."], people: [{ name: "澪", reading: "みお", description: "The narrator" }], open: [] }, model: "claude-x", tokens: { total: 900 } }));
  expect(screen.getByText("Mio woke up.")).toBeVisible();
  expect(screen.getByText("The narrator")).toBeVisible();
  // Closing the panel keeps the recap; closing the book ends an unfinished one.
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByText("Mio woke up.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Story so far" }));
  expect(screen.getByText("Mio woke up.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Write again/ }));
  await waitFor(() => expect(requests()).toHaveLength(2));
  unmount();
  expect(invoke).toHaveBeenCalledWith("cancel_story_so_far");
});

const quizAnswer = {
  questions: [
    { question: "Who moved to town?", answer: "Mio", wrong: ["Kenta", "Aoi", "Rin"], explanation: "She arrives first.", quote: "澪が来た。" },
    { question: "Why did he lie?", answer: "To protect him", wrong: ["For money", "As a joke", "Out of anger"], explanation: "He feared for him.", quote: "" },
  ],
};
/** Two chapters in two files, with the reader on the last page of the first. */
function twoChapters(offer: boolean) {
  const long = "澪が来た。".repeat(120);
  mock.sections = [`<p>${long}</p>`, "<p>秘密だ。</p>"].map((html, index) =>
    ({ index, href: `${index}.xhtml`, url: `/${index}.xhtml`, linear: true, html }));
  mock.toc = [{ label: "第一章", href: "0.xhtml" }, { label: "第二章", href: "1.xhtml" }];
  const page = (index: number, displayed: { page: number; total: number }) => {
    const doc = new DOMParser().parseFromString(mock.sections[index].html, "text/html");
    const range = doc.createRange();
    const text = doc.querySelector("p")!.firstChild as Text;
    range.setStart(text, index ? 2 : text.length);
    mock.getRange.mockReturnValue(range);
    mock.location = { start: { index, cfi: `cfi-${index}`, displayed }, end: { index, cfi: `end-${index}`, displayed } };
    mock.listeners.get("relocated")?.(mock.location);
  };
  mock.next.mockImplementation(async () => page(1, { page: 1, total: 2 }));
  const original = vi.mocked(invoke).getMockImplementation()!;
  const answers: ((value: unknown) => void)[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args, options) =>
    command === "reader_ai_options" ? { quiz_offer: offer, quiz_questions: 6 }
      : command === "quiz_chapter" ? new Promise(resolve => { answers.push(resolve); }) : original(command, args, options));
  const requests = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "quiz_chapter");
  return { long, page, answers, requests };
}

it("offers a quiz after a chapter, sends only that chapter on a click and accepts I don't know", async () => {
  const { long, page, answers, requests } = twoChapters(true);
  const { unmount } = render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Chapter quiz" })).toBeEnabled());
  await act(async () => page(0, { page: 3, total: 3 }));
  fireEvent.click(screen.getByLabelText("Next page"));
  const accept = await screen.findByRole("button", { name: /Take a quick quiz/ });
  expect(within(accept.parentElement!).getByText("第一章")).toBeVisible();
  expect(requests()).toHaveLength(0);
  fireEvent.click(accept);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][1]).toMatchObject({ bookId: 1, chapter: { label: "第一章", text: long } });
  await act(async () => answers[0]({ analysis: quizAnswer, model: "claude-x", tokens: { total: 900 } }));
  const answersShown = () => within(screen.getByRole("group", { name: "Answers" })).getAllByRole("button");
  expect(answersShown()).toHaveLength(5);
  expect(screen.queryByText("She arrives first.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Kenta" }));
  expect(screen.getByText("Not quite.")).toBeVisible();
  expect(screen.getByRole("button", { name: /Mio.*Correct answer/ })).toBeDisabled();
  expect(screen.getByText("澪が来た。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Next question" }));
  fireEvent.click(screen.getByRole("button", { name: "I don't know" }));
  expect(screen.getByText("Here is the answer.")).toBeVisible();
  expect(screen.getByText("That was the last question.")).toBeVisible();
  // Closing the panel keeps the quiz; closing the book ends an unfinished one.
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Chapter quiz" }));
  expect(screen.getByText("Why did he lie?")).toBeVisible();
  fireEvent.click(await screen.findByText("New quiz"));
  expect(screen.getByLabelText(/The previous chapter/)).toBeChecked();
  expect(screen.getByLabelText("Questions")).toHaveValue("6");
  fireEvent.click(screen.getByLabelText("Everything up to this page"));
  fireEvent.change(screen.getByLabelText("Questions"), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /Start quiz/ }));
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(requests()[1][1]).toMatchObject({ chapter: { label: "第一章 – 第二章", text: `${long}\n秘密`, questions: 10 } });
  unmount();
  expect(invoke).toHaveBeenCalledWith("cancel_chapter_quiz");
});

it("offers nothing when it is turned off, and mid-chapter sends only text up to the page", async () => {
  const { page, requests } = twoChapters(false);
  render(<EpubReader bookId={1} onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Chapter quiz" })).toBeEnabled());
  await act(async () => page(0, { page: 3, total: 3 }));
  fireEvent.click(screen.getByLabelText("Next page"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("reader_ai_options", { tool: "claude" }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.queryByRole("button", { name: /Take a quick quiz/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chapter quiz" }));
  fireEvent.click(await screen.findByLabelText(/This chapter, up to this page/));
  fireEvent.click(screen.getByRole("button", { name: /Start quiz/ }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][1]).toMatchObject({ chapter: { label: "第二章", text: "秘密" } });
});
