import { act, render, fireEvent, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import Reader from "./Reader";

const mock = vi.hoisted(() => ({
  display: vi.fn<(cfi?: string) => Promise<void>>(),
  next: vi.fn(async () => {}),
  prev: vi.fn(async () => {}),
  direction: vi.fn(),
  resize: vi.fn(),
  currentCfi: undefined as string | undefined,
  location: undefined as undefined | (() => unknown),
  loaded: undefined as unknown,
  book: undefined as unknown,
  relocated: undefined as undefined | ((location: { start: { cfi: string } }) => void),
  destroy: vi.fn(),
  content: undefined as
    undefined | ((contents: { document: Document; cfiFromRange: () => string }) => void),
  caret: undefined as undefined | { node: Text; offset: number },
}));
vi.mock("../../../packages/reader-core/caret", () => ({ caretAt: () => mock.caret }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./localBook", () => ({ localBook: vi.fn(async () => undefined) }));
vi.mock("epubjs", () => ({
  default: () => ({
    opened: Promise.resolve(),
    destroy: mock.destroy,
    loaded: mock.loaded,
    renderTo: () => ({
      hooks: {
        content: {
          register: (hook: typeof mock.content) => {
            mock.content = hook;
          },
        },
      },
      display: mock.display,
      started: Promise.resolve(),
      direction: mock.direction,
      next: mock.next,
      prev: mock.prev,
      resize: mock.resize,
      book: mock.book,
      getRange: (cfi: string) => ranges.get(cfi),
      currentLocation: () => mock.location ? mock.location() : mock.currentCfi ? { start: { cfi: mock.currentCfi } } : undefined,
      on: (_event: string, handler: typeof mock.relocated) => {
        if (_event === "relocated" && !mock.relocated) mock.relocated = handler;
      },
      destroy: () => { mock.relocated = undefined; },
    }),
  }),
}));
const ranges = new Map<string, Range>();
beforeEach(() => {
  vi.useFakeTimers();
  mock.display.mockImplementation(async () => {});
  mock.next.mockImplementation(async () => {});
  mock.prev.mockImplementation(async () => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  mock.display.mockReset();
  mock.next.mockReset();
  mock.prev.mockReset();
  mock.currentCfi = mock.location = mock.loaded = mock.book = undefined;
  mock.relocated = undefined;
  ranges.clear();
});
function relocate(cfi: string) {
  mock.currentCfi = cfi;
  mock.relocated?.({ start: { cfi } });
}
async function finishNavigation() {
  await act(async () => { await vi.advanceTimersByTimeAsync(80); });
}
const progressSaves = () => vi.mocked(invoke).mock.calls.filter(([, input]) => {
  const args = (input as { args?: { action?: string; kind?: string } })?.args;
  return args?.action === "userSave" && args.kind === "progress";
});
it("a completed ordinary word tap shows definitions and records history without saving an excerpt", async () => {
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (command === "lookup_text")
      return {
        target: { surface: "猫", lemma: "猫", reading: "ねこ" },
        entries: [{ term: "猫", reading: "ねこ", definitions: ["cat"] }],
        elapsedMs: 1,
        dictionaryBytes: 1,
      };
    const args = (input as { args: Record<string, unknown> }).args;
    if (args.action === "userState") return { progress: null, passages: [], next: null };
    return { recorded: true };
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  await act(async () => {
    render(<Reader selected={selected} />);
  });
  const doc = document.implementation.createHTMLDocument();
  const p = doc.createElement("p");
  p.textContent = "猫。";
  doc.body.append(p);
  mock.caret = { node: p.firstChild as Text, offset: 0 };
  mock.content?.({ document: doc, cfiFromRange: () => "epubcfi(/6/2)" });
  function pointer(type: string) {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { isPrimary: true, clientX: 0, clientY: 0, pointerId: 1 });
    p.dispatchEvent(event);
  }
  await act(async () => {
    pointer("pointerdown");
    pointer("pointerup");
  });
  expect(invoke).toHaveBeenCalledWith("mobile_storage", {
    args: expect.objectContaining({
      action: "historyRecord",
      ...identity,
      fields: expect.objectContaining({ surface: "猫", sentence: "猫。" }),
    }),
  });
  expect(invoke).not.toHaveBeenCalledWith("mobile_storage", {
    args: expect.objectContaining({ action: "userSave", kind: "passage" }),
  });
  const popup = screen.getByRole("dialog", { name: "猫" });
  // The opening touch's synthesized click lands outside the newly opened modal.
  fireEvent.click(popup, { clientX: -1, clientY: -1 });
  expect(popup.hasAttribute("open")).toBe(true);
  const down = new Event("pointerdown", { bubbles: true });
  Object.assign(down, { clientX: -1, clientY: -1 });
  fireEvent(popup, down);
  fireEvent.click(popup, { clientX: -1, clientY: -1 });
  expect(popup.hasAttribute("open")).toBe(false);
});
const identity = { ns: "a".repeat(32), id: "b".repeat(32), version: `sha256-${"c".repeat(64)}` };
const selected = { name: "Book", id: "c".repeat(64), bytes: new ArrayBuffer(0), catalog: identity };
const nativeState = (cfi: string) => ({
  progress: { contentVersion: identity.version, deleted: false, fields: { locationCfi: cfi } },
  passages: [], pending: 0, next: null,
});

it("analyzes the tapped sentence on the PC, takes a question and never sends anything before the click", async () => {
  const asked: Record<string, unknown>[] = [];
  let reads = 0;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (command === "lookup_text") {
      const { offset } = input as { offset: number };
      return { target: { surface: "古い灯台", lemma: "灯台", reading: "とうだい" }, matchedSpan: { start: offset - 2, end: offset + 2 }, entries: [], elapsedMs: 1, dictionaryBytes: 1 };
    }
    const args = (input as { args: Record<string, unknown> }).args;
    if (args.action === "historyList") return { rows: [], next: null, settings: { enabled: true, retentionLimit: 100 }, pending: 0 };
    if (args.action !== "ai") return { progress: null, passages: [], next: null };
    const request = args.request as Record<string, unknown>;
    asked.push(request);
    if (request.action !== "read") return { job: String(request.action) };
    if (request.job === "question") return { done: true, result: { analysis: "Because it is old.", model: "m", tokens: { total: 5 } } };
    return reads++ ? { done: true, result: { analysis: { translation: "An old lighthouse." }, model: "m", tokens: null } }
      : { done: false, seen: 1, text: '{"translation":"An old' };
  });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  await act(async () => { render(<Reader selected={selected} />); });
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = "<p>前の文。</p><p>古い灯台だ。</p>";
  const p = doc.body.lastElementChild!;
  mock.caret = { node: p.firstChild as Text, offset: 2 };
  mock.content?.({ document: doc, cfiFromRange: () => "epubcfi(/6/2!/4)" });
  await act(async () => {
    for (const type of ["pointerdown", "pointerup"])
      p.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { isPrimary: true, clientX: 0, clientY: 0, pointerId: 1 }));
  });
  expect(asked).toEqual([]);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Analyze with AI/ })); });
  expect(asked[0]).toEqual({ action: "sentence", bookId: identity.id, word: "古い灯台",
    passage: { before: ["前の文。"], sentence: "古い灯台だ。", after: [], offset: 0, furigana: [] } });
  expect(screen.getByText("An old")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(screen.getByText("An old lighthouse.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Question about this passage"), { target: { value: "Why?" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask" })); });
  expect(asked.find(request => request.action === "question")).toMatchObject({ asked: { question: "Why?", turns: [], explained: '{"translation":"An old lighthouse."}' } });
  expect(screen.getByText("Because it is old.")).toBeTruthy();
});
it("sends no recap when the place on the page is unknown", async () => {
  vi.mocked(invoke).mockImplementation(async () => ({ progress: null, passages: [], next: null }));
  await act(async () => { render(<Reader selected={selected} />); });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  fireEvent.click(screen.getByRole("button", { name: "Open reader menu" }));
  fireEvent.click(screen.getByRole("button", { name: "✦ Story so far" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Write recap/ })); });
  expect(screen.getByText(/nothing was sent/)).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.some(([, input]) => (input as { args?: { action?: string } })?.args?.action === "ai")).toBe(false);
});
it("reanchors reflow and pause/resume cleanup without saving rounded page starts", async () => {
  vi.mocked(invoke).mockResolvedValue(nativeState("epubcfi(/6/40)"));
  mock.display.mockImplementationOnce(async () => { relocate("epubcfi(/6/38)"); });
  let unmount!: () => void;
  await act(async () => { ({ unmount } = render(<Reader selected={selected} />)); });
  const pane = screen.getByLabelText("Book pages");
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({ width: 400, height: 800 } as DOMRect);
  mock.display.mockImplementationOnce(async () => { relocate("epubcfi(/6/36)"); });
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(mock.resize).toHaveBeenCalledWith(400, 800);
  expect(mock.display).toHaveBeenLastCalledWith("epubcfi(/6/38)");
  await act(async () => {
    window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "pause" }));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "resume" }));
  });
  expect(mock.display).toHaveBeenLastCalledWith("epubcfi(/6/40)");
  await act(async () => { unmount(); });
  expect(progressSaves()).toHaveLength(0);
});

it("periodically follows a PC change while open without writing its rounded display", async () => {
  let state = nativeState("epubcfi(/6/2)");
  vi.mocked(invoke).mockImplementation(async (_, input) =>
    (input as { args?: { action?: string } })?.args?.action === "historyList" ? undefined : state);
  mock.display.mockImplementation(async cfi => { if (cfi) relocate(cfi); });
  await act(async () => { render(<Reader selected={selected} />); });
  state = nativeState("epubcfi(/6/80)");
  mock.display.mockImplementationOnce(async () => { relocate("epubcfi(/6/78)"); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(mock.display).toHaveBeenLastCalledWith("epubcfi(/6/80)");
  expect(screen.getByText("Moved to synced reading position.")).toBeTruthy();
  expect(screen.queryByText("Reading position updated on another device.")).toBeNull();
  // The canonical CFI remains the agreement, even when epub.js rounded it.
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(mock.display).toHaveBeenCalledTimes(2);
  expect(progressSaves()).toHaveLength(0);
});

it.each(["Keep this position", "Go to synced position"])(
  "holds dirty navigation through pause/resume and further turns until %s",
  async choice => {
    let complete!: (state: ReturnType<typeof nativeState>) => void;
    let prepared: ReturnType<typeof nativeState> | Promise<ReturnType<typeof nativeState>> = nativeState("epubcfi(/6/2)");
    vi.mocked(invoke).mockImplementation(async (_, input) => {
      const args = (input as { args: Record<string, unknown> }).args;
      return args.action === "userPrepareOpen" ? prepared : nativeState("epubcfi(/6/2)");
    });
    mock.display.mockImplementation(async cfi => { if (cfi) relocate(cfi); });
    await act(async () => { render(<Reader selected={selected} />); });
    prepared = new Promise(resolve => { complete = resolve; });
    // A turn made while a PC check is in flight is held until the check answers.
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    mock.next.mockImplementationOnce(async () => { relocate("epubcfi(/6/4)"); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Next page" })); });
    await finishNavigation();
    expect(progressSaves()).toHaveLength(0);
    await act(async () => {
      prepared = nativeState("epubcfi(/6/80)");
      complete(prepared);
    });
    expect(screen.getByText("Reading position updated on another device.")).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "pause" }));
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "resume" }));
    });
    expect(mock.display).toHaveBeenLastCalledWith("epubcfi(/6/4)");
    expect(screen.getByText("Reading position updated on another device.")).toBeTruthy();
    mock.next.mockImplementationOnce(async () => { relocate("epubcfi(/6/6)"); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Next page" })); });
    await finishNavigation();
    expect(progressSaves()).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: choice })); });
    expect(screen.queryByText("Reading position updated on another device.")).toBeNull();
    if (choice === "Keep this position") {
      expect(progressSaves()).toHaveLength(1);
      expect(progressSaves()[0][1]).toEqual({ args: expect.objectContaining({
        kind: "progress", fields: { locationCfi: "epubcfi(/6/6)" },
      }) });
    } else {
      expect(mock.display).toHaveBeenLastCalledWith("epubcfi(/6/80)");
      await act(async () => { window.dispatchEvent(new Event("pagehide")); });
      expect(progressSaves()).toHaveLength(0);
    }
  },
);

it.each(["deleted", "version"])("ignores %s PC progress during visible checks", async invalid => {
  let state = nativeState("epubcfi(/6/2)");
  vi.mocked(invoke).mockImplementation(async () => state);
  await act(async () => { render(<Reader selected={selected} />); });
  state = nativeState("epubcfi(/6/80)");
  if (invalid === "deleted") state.progress.deleted = true;
  else state.progress.contentVersion = "other-version";
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(mock.display).toHaveBeenCalledTimes(1);
  expect(progressSaves()).toHaveLength(0);
});

it("does not overlap visible checks, skips hidden checks, and quietly saves navigation after an offline check", async () => {
  let fail!: (reason: Error) => void;
  let prepared: ReturnType<typeof nativeState> | Promise<ReturnType<typeof nativeState>> = nativeState("epubcfi(/6/2)");
  vi.mocked(invoke).mockImplementation(async (_, input) => {
    const args = (input as { args: Record<string, unknown> }).args;
    if (args.action === "historyList") return undefined;
    return args.action === "userPrepareOpen" ? prepared : nativeState("epubcfi(/6/2)");
  });
  const prepareCalls = () => vi.mocked(invoke).mock.calls.filter(([, input]) =>
    (input as { args?: { action?: string } })?.args?.action === "userPrepareOpen");
  await act(async () => { render(<Reader selected={selected} />); });
  prepared = new Promise((_, reject) => { fail = reject; });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  mock.next.mockImplementationOnce(async () => { relocate("epubcfi(/6/4)"); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Next page" })); });
  await finishNavigation();
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(prepareCalls()).toHaveLength(2);
  expect(progressSaves()).toHaveLength(0);
  await act(async () => { fail(new Error("PC unavailable")); });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(progressSaves()).toHaveLength(1);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(prepareCalls()).toHaveLength(2);
  visibility.mockRestore();
});

it("offers manual offline lookup in the reader menu without borrowing book context", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "lookup_text") return { target: { surface: "猫", lemma: "猫", reading: "ねこ" }, entries: [{ term: "猫", reading: "ねこ", definitions: ["cat"] }], elapsedMs: 1, dictionaryBytes: 1 };
    if (command === "dictionary_manage") return [];
    if (command === "dictionary_import_status") return { running: false, progress: {} };
    return { progress: null, passages: [], next: null };
  });
  await act(async () => { render(<Reader />); });
  fireEvent.click(screen.getByRole("button", { name: "Open reader menu" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Dictionary" })); });
  fireEvent.change(screen.getByLabelText("Japanese word"), { target: { value: "猫" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Look up" })); });
  expect(invoke).toHaveBeenCalledWith("lookup_text", { text: "猫", offset: 0 });
  expect(screen.getByText("cat")).toBeTruthy();
});
it("restores native progress and saves a deliberate turn once, including backwards reading", async () => {
  vi.mocked(invoke).mockImplementation(async (_, input) => {
    const args = (input as { args: Record<string, unknown> }).args;
    return args.action === "userState" || args.action === "userPrepareOpen"
      ? {
          progress: { contentVersion: identity.version, fields: { locationCfi: "epubcfi(/6/2)" } },
          passages: [],
          next: null,
        }
      : {};
  });
  await act(async () => {
    render(<Reader selected={selected} />);
  });
  expect(mock.display).toHaveBeenCalledWith("epubcfi(/6/2)");
  mock.next.mockImplementationOnce(async () => { relocate("epubcfi(/6/4)"); });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  });
  // Pause before the animation-frame settlement: a confirmed deliberate
  // relocation still checkpoints once, without waiting for another page turn.
  await act(async () => {
    window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "pause" }));
  });
  await finishNavigation();
  expect(invoke).toHaveBeenCalledWith("mobile_storage", {
    args: expect.objectContaining({
      action: "userSave",
      ...identity,
      kind: "progress",
      fields: { locationCfi: "epubcfi(/6/4)" },
    }),
  });
  expect(localStorage.getItem(`tmw-local-cfi-${selected.id}`)).toBe("epubcfi(/6/4)");
  expect(progressSaves()).toHaveLength(1);
  await act(async () => {
    window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "pause" }));
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(progressSaves()).toHaveLength(1);
  mock.prev.mockImplementationOnce(async () => { relocate("epubcfi(/6/2)"); });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  });
  await finishNavigation();
  expect(localStorage.getItem(`tmw-local-cfi-${selected.id}`)).toBe("epubcfi(/6/2)");
  expect(progressSaves()).toHaveLength(2);
});
it("does not restore an anchor from a different source version", async () => {
  vi.mocked(invoke).mockResolvedValue({
    progress: {
      contentVersion: `sha256-${"d".repeat(64)}`,
      fields: { locationCfi: "epubcfi(/6/old)" },
    },
    passages: [],
    next: null,
  });
  await act(async () => {
    render(<Reader selected={selected} />);
  });
  expect(mock.display).toHaveBeenCalledWith(undefined);
});

it("waits for PC progress before display and checks again on foreground resume", async () => {
  let complete!: (state: unknown) => void;
  const pending = new Promise(resolve => { complete = resolve; });
  vi.mocked(invoke).mockImplementation(async (_, input) => {
    const args = (input as { args: Record<string, unknown> }).args;
    if (args.action === "userPrepareOpen") return pending;
    return {};
  });
  await act(async () => { render(<Reader selected={selected} />); });
  expect(mock.display).not.toHaveBeenCalled();
  await act(async () => {
    complete({ progress: { contentVersion: identity.version, fields: { locationCfi: "epubcfi(/6/80)" } } });
  });
  expect(mock.display).toHaveBeenCalledWith("epubcfi(/6/80)");
  expect(invoke).not.toHaveBeenCalledWith("mobile_storage", { args: expect.objectContaining({ action: "userSave" }) });
  const before = vi.mocked(invoke).mock.calls.filter(([, input]) => (input as { args?: { action?: string } })?.args?.action === "userPrepareOpen").length;
  await act(async () => { window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "resume" })); });
  expect(vi.mocked(invoke).mock.calls.filter(([, input]) => (input as { args?: { action?: string } })?.args?.action === "userPrepareOpen")).toHaveLength(before + 1);
});

it("opens offline from saved progress without uploading the initial rounded page", async () => {
  vi.mocked(invoke).mockImplementation(async (_, input) => {
    const args = (input as { args: Record<string, unknown> }).args;
    if (args.action === "userPrepareOpen") throw new Error("PC unavailable");
    if (args.action === "userState") return { progress: { contentVersion: identity.version, fields: { locationCfi: "epubcfi(/6/40)" } } };
    return {};
  });
  mock.display.mockImplementationOnce(async () => { mock.relocated?.({ start: { cfi: "epubcfi(/6/38)" } }); });
  let unmount!: () => void;
  await act(async () => { ({ unmount } = render(<Reader selected={selected} />)); });
  expect(mock.display).toHaveBeenCalledWith("epubcfi(/6/40)");
  expect(screen.getAllByText(/Could not check the PC reading position/).length).toBeGreaterThan(0);
  await act(async () => {
    window.dispatchEvent(new CustomEvent("tmw-lifecycle", { detail: "pause" }));
    unmount();
  });
  expect(invoke).not.toHaveBeenCalledWith("mobile_storage", { args: expect.objectContaining({ action: "userSave" }) });
});

it("opens the immersive control sheet with a bottom-edge swipe and checkpoints before exit", async () => {
  vi.mocked(invoke).mockResolvedValue({ progress: null, passages: [], next: null });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  const exit = vi.fn();
  await act(async () => {
    render(<Reader selected={selected} onExit={exit} />);
  });
  const handle = screen.getByRole("button", { name: "Open reader menu" });
  handle.setPointerCapture = vi.fn();
  const down = new Event("pointerdown", { bubbles: true });
  Object.assign(down, { clientX: 150, clientY: 800, pointerId: 1 });
  const up = new Event("pointerup", { bubbles: true });
  Object.assign(up, { clientX: 160, clientY: 730, pointerId: 1 });
  await act(async () => {
    handle.dispatchEvent(down);
    handle.dispatchEvent(up);
  });
  expect(screen.getByRole("dialog", { name: "Reading controls" }).getAttribute("open")).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Exit reader" }));
  expect(exit).toHaveBeenCalledOnce();
});

it("turns pages directly from the visible bar without opening the menu", async () => {
  vi.mocked(invoke).mockResolvedValue({ progress: null, passages: [], next: null });
  mock.next.mockClear();
  mock.prev.mockClear();
  await act(async () => {
    render(<Reader selected={selected} />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  });
  await finishNavigation();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  });
  expect(mock.next).toHaveBeenCalledOnce();
  expect(mock.prev).toHaveBeenCalledOnce();
  expect(mock.direction).toHaveBeenCalledWith("ltr");
  expect(screen.getByText("Reading controls").closest("dialog")?.hasAttribute("open")).toBe(false);
});

it("turns blank edges in a translated chapter but ignores blank center taps and drags", async () => {
  vi.mocked(invoke).mockResolvedValue({ progress: null, passages: [], next: null });
  mock.next.mockClear();
  mock.prev.mockClear();
  mock.caret = undefined;
  vi.mocked(invoke).mockClear();
  await act(async () => {
    render(<Reader selected={selected} />);
  });
  const pane = screen.getByLabelText("Book pages");
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({ left: 10, width: 390 } as DOMRect);
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  try {
    vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue({ left: -770 } as DOMRect);
    const doc = iframe.contentDocument!;
    mock.content?.({ document: doc, cfiFromRange: () => "epubcfi(/6/2)" });
    function pointer(type: string, x: number) {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { isPrimary: true, clientX: x, clientY: 100, pointerId: 1 });
      doc.body.dispatchEvent(event);
    }
    async function tap(x: number) {
      await act(async () => {
        pointer("pointerdown", x);
        pointer("pointerup", x);
      });
      await finishNavigation();
    }
    await tap(1160); // 380px into the pane, although 1160px into the chapter.
    await tap(790); // 10px into the pane.
    await tap(970); // Center blank space.
    await act(async () => {
      pointer("pointerdown", 1160);
      pointer("pointermove", 1120);
      pointer("pointerup", 1160);
    });
    expect(mock.next).toHaveBeenCalledOnce();
    expect(mock.prev).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalledWith("lookup_text", expect.anything());
    expect(screen.getByText("Reading controls").closest("dialog")?.hasAttribute("open")).toBe(
      false,
    );
  } finally {
    iframe.remove();
  }
});



it("opens local illustrations only after a stationary tap and does not look up text", async () => {
  vi.mocked(invoke).mockImplementation(async () => ({ progress: null, passages: [], next: null }));
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  await act(async () => { render(<Reader selected={selected} />); });
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = '<img src="blob:fixture">';
  mock.content?.({ document: doc, cfiFromRange: () => "" });
  function pointer(type: string, x: number) {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { isPrimary: true, clientX: x, clientY: 10, pointerId: 1 });
    doc.images[0].dispatchEvent(event);
  }
  act(() => { pointer("pointerdown", 10); pointer("pointermove", 50); pointer("pointerup", 50); });
  expect(screen.queryByLabelText("Illustration")).toBeNull();
  act(() => { pointer("pointerdown", 10); pointer("pointerup", 10); });
  fireEvent.click(screen.getByLabelText("Zoom in"));
  expect(screen.getByAltText("Book illustration").style.width).toBe("150%");
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "lookup_text")).toBe(false);
  act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
  expect(screen.queryByLabelText("Illustration")).toBeNull();
});

/** Two chapters in two files; the page shows the end of the first until it is turned. */
function twoChapters() {
  const first = "あ".repeat(400);
  const docs = [first, "次の章。秘密。"].map((text, index) => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = `<p>${text}</p>`;
    const range = doc.createRange();
    const [node, end] = [doc.querySelector("p")!.firstChild!, index ? 4 : text.length];
    range.setStart(node, 0); range.collapse(true); ranges.set(`start${index}`, range);
    const stop = doc.createRange();
    stop.setStart(node, end); stop.collapse(true); ranges.set(`end${index}`, stop);
    return doc;
  });
  const sections = docs.map((_, index) => ({ index, url: String(index), href: `${index}.xhtml` }));
  mock.book = { spine: { get: (at: number | string) => sections.find(item => item.index === at || item.href === at) ?? null }, load: async (url: string) => docs[Number(url)] };
  mock.loaded = { navigation: Promise.resolve({ toc: [{ label: "一", href: "0.xhtml" }, { label: "二", href: "1.xhtml" }] }) };
  let page = 0;
  mock.location = () => ({ start: { index: page, cfi: `start${page}`, displayed: { page: 1, total: 1 } }, end: { index: page, cfi: `end${page}`, displayed: { page: 1, total: 1 } } });
  mock.next.mockImplementation(async () => { page = 1; });
  const sent: Record<string, unknown>[] = [];
  vi.mocked(invoke).mockImplementation(async (_, input) => {
    const args = (input as { args?: Record<string, unknown> })?.args ?? {};
    if (args.action !== "ai") return { progress: null, passages: [], next: null };
    const request = args.request as Record<string, unknown>;
    sent.push(request);
    if (request.action !== "read") return { job: "j" };
    return { done: true, result: { model: "m", tokens: null, analysis: { questions: [{ question: "誰?", answer: "澪", wrong: ["猫", "犬", "鳥"], explanation: "e", quote: "q" }] } } };
  });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  return { first, sent };
}
const turnPage = async () => {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Next page" })); });
  await finishNavigation();
};

it("offers a quiz about the finished chapter only, and sends nothing before it is accepted", async () => {
  const { first, sent } = twoChapters();
  localStorage.setItem("tmw-quiz-questions", "3");
  await act(async () => { render(<Reader selected={selected} />); });
  await turnPage();
  expect(sent).toEqual([]);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Take a quick quiz/ })); });
  expect(sent[0]).toEqual({ action: "quiz", bookId: identity.id, chapter: { label: "一", text: first, questions: 3 } });
  expect(screen.queryByText(/Take a quick quiz/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "I don't know" }));
  expect(screen.getByText("Here is the answer.")).toBeTruthy();
  // Everything up to the page includes the start of the second chapter, but not what follows.
  fireEvent.click(screen.getByText("New quiz"));
  fireEvent.click(screen.getByLabelText("Everything up to this page"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Start quiz/ })); });
  expect(sent.filter(request => request.action === "quiz")[1]).toMatchObject({ chapter: { text: `${first}\n次の章。` } });
});

it("does not offer a quiz when that is turned off, and Back leaves a menu page before the menu", async () => {
  twoChapters();
  localStorage.setItem("tmw-quiz-offer", "false");
  await act(async () => { render(<Reader selected={selected} />); });
  await turnPage();
  expect(screen.queryByText(/Take a quick quiz/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open reader menu" }));
  fireEvent.click(screen.getByRole("button", { name: "Aa Text and theme" }));
  expect(screen.getByLabelText("Reading theme")).toBeTruthy();
  const back = async () => { await act(async () => { history.back(); await vi.advanceTimersByTimeAsync(50); }); };
  await back();
  expect(screen.queryByLabelText("Reading theme")).toBeNull();
  expect(screen.getByRole("dialog", { name: "Reading controls" }).hasAttribute("open")).toBe(true);
  await back();
  expect(screen.queryByRole("dialog", { name: "Reading controls" })).toBeNull();
});
