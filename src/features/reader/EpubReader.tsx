import { illustrationSource, lineHeight, loadTypography, usePeek, type Typography } from "../../../packages/reader-core/comfort";
import { Illustration, PeekButton, TypographyControls } from "../../../packages/reader-core/ComfortControls";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { localDay } from "../../../packages/reader-core/readingActivity";
import { useReadingActivity } from "./useReadingActivity";
import { READER_FURIGANA_KEY, applyReaderFurigana } from "../../../packages/reader-core/readerFurigana";
import { READER_WRITING_KEY, readerWriting, applyReaderWriting } from "../../../packages/reader-core/readerWriting";
import { READER_THEME_KEY, readerThemes, readerTheme, applyReaderColors, type ReaderTheme } from "../../../packages/reader-core/readerTheme";
import { caretAt } from "../../../packages/reader-core/caret";
import { ReadingStatus } from "../../components/ReadingStatus";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import ePub, { type Book, type Rendition } from "epubjs";
import { dictionaryTextAt, japaneseWordAt } from "./dictionaryText";
import { readerRenditionOptions } from "./readerConfig";
import { turnReaderPage } from "./readerNavigation";
import { readerProgress, type ProgressLocation } from "./readerProgress";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { passageAt, sentenceAt, type Passage } from "./passageContext";
import { SentenceAnalysis } from "../../../packages/reader-core/SentenceAnalysis";
import { StorySoFar } from "../../../packages/reader-core/StorySoFar";
import { pageStart, useStorySoFar } from "../../../packages/reader-core/useStorySoFar";
import { ChapterQuiz, QuizOffer } from "../../../packages/reader-core/ChapterQuiz";
import { Chapters, type ChapterBook, type QuizScopes } from "../../../packages/reader-core/chapterText";
import { useChapterQuiz } from "../../../packages/reader-core/useChapterQuiz";
import { useQuizOffer } from "../../../packages/reader-core/useQuizOffer";
import { useSentenceAnalysis } from "../../../packages/reader-core/useSentenceAnalysis";
import { desktopAi } from "./desktopAi";
import { closeReaderMenus } from "./closeReaderMenus";
import { ReaderMenu } from "./ReaderMenu";
import { SavedPassages } from "../../components/SavedPassages";
import { LookupHistory } from "../../components/LookupHistory";
import { portableDictionaryId } from "../../../packages/reader-core/dictionaryLookup";
import type { ChunkDictionaryEntry, ChunkLookupResponse } from "../../../packages/reader-core/dictionaryLookup";
import DictionaryGlossary from "../../../packages/reader-core/DictionaryGlossary";
import DictionaryManager from "../../../packages/reader-core/DictionaryManager";
import ChapterPicker, { type Chapter } from "../../../packages/reader-core/ChapterPicker";
import { PositionSync, type PositionSnapshot } from "./positionSync";

type ReaderBook = { id: number; filePath: string; title: string; contentKey: string };
type Theme = ReaderTheme;
/** Reads the text around a click; `back` leads from the click to the start of the word. */
type ReadPassage = (back: number, before: number, after: number) => Passage & { position: number } | null;
const FONT_MIN = 80;
const FONT_MAX = 180;

export function EpubReader({
  bookId,
  onClose,
  initialCfi,
}: {
  bookId: number;
  onClose: () => void;
  initialCfi?: string;
}) {
  const [target, setTarget] = useState<{
    sourceBookId: number;
    bookId: number;
    cfi: string;
  } | null>(null);
  const current = target?.sourceBookId === bookId ? target : null;
  return (
    <ReaderSession
      key={current?.bookId ?? bookId}
      bookId={current?.bookId ?? bookId}
      initialCfi={current?.cfi ?? initialCfi}
      onClose={onClose}
      onHistoryJump={(nextBookId, cfi) =>
        setTarget({ sourceBookId: bookId, bookId: nextBookId, cfi })
      }
    />
  );
}

function ReaderSession({
  bookId,
  onClose,
  initialCfi,
  onHistoryJump,
}: {
  bookId: number;
  onClose: () => void;
  initialCfi?: string;
  onHistoryJump: (bookId: number, cfi: string) => void;
}) {
  const [hideFurigana, setHideFurigana] = useState(() => localStorage.getItem(READER_FURIGANA_KEY) === "true");
  const [writing, setWriting] = useState(() => readerWriting(localStorage.getItem(READER_WRITING_KEY)));
  const host = useRef<HTMLDivElement>(null);
  const rendition = useRef<Rendition | null>(null);
  const book = useRef<Book | null>(null);
  const fixedLayout = useRef(false);
  const latestLocation = useRef<string | null>(null);
  const positionSync = useRef<PositionSync | null>(null);
  const navigationIntent = useRef<{ view: Rendition; pending: boolean; active: number } | null>(null);
  const suppressPosition = useRef(false);
  const [remotePosition, setRemotePosition] = useState<PositionSnapshot | null>(null);
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  const [typography, setTypography] = useState(() => loadTypography("gothic"));
  const [fixed, setFixed] = useState(false);
  const [image, setImage] = useState<string>();
  const [jumps, setJumps] = useState<string[]>([]);
  const [full, setFull] = useState(false);
  const help = useRef<HTMLDialogElement>(null);
  const peek = usePeek(rendition);
  const [readerBook, setReaderBook] = useState<ReaderBook | null>(null);
  const [theme, setTheme] = useState<Theme>(() =>
    readerTheme(localStorage.getItem(READER_THEME_KEY), "dark"),
  );
  const [fontSize, setFontSize] = useState(
    () => Number(localStorage.getItem("tmw-reader-font-size")) || 110,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [activityReady, setActivityReady] = useState(false);
  const prepareActivityAdvance = useReadingActivity(bookId, !busy && activityReady, rendition, setError, readerBook?.contentKey, fixedLayout);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersReady, setChaptersReady] = useState(false);
  const [chapterPending, setChapterPending] = useState(false);
  const [finished, setFinished] = useState(false);
  const [statusRevision, setStatusRevision] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [dictionaryOpen, setDictionaryOpen] = useState(false);
  const [dictionaryManagerOpen, setDictionaryManagerOpen] = useState(false);
  const [dictionaryEnabled, setDictionaryEnabled] = useState(
    () => localStorage.getItem("tmw-dictionary-enabled") !== "false",
  );
  const [dictionaryQuery, setDictionaryQuery] = useState("");
  const [dictionaryEntries, setDictionaryEntries] = useState<ChunkDictionaryEntry[]>([]);
  const [dictionaryError, setDictionaryError] = useState<string | null>(null);
  const [dictionaryModifier, setDictionaryModifier] = useState<"alt" | "ctrl">(() =>
    localStorage.getItem("tmw-dictionary-modifier") === "ctrl" ? "ctrl" : "alt",
  );
  const [passagesOpen, setPassagesOpen] = useState(false);
  const [sentence, setSentence] = useState("");
  const [passageNote, setPassageNote] = useState("");
  const [passageMessage, setPassageMessage] = useState<string | null>(null);
  const [savingPassage, setSavingPassage] = useState(false);
  const [selection, setSelection] = useState<{ surface: string; cfi: string; passage: ReadPassage; back: number } | null>(null);
  const ai = useMemo(() => desktopAi(bookId), [bookId]);
  const sentenceAnalysis = useSentenceAnalysis(ai);
  // The same word on the same spot keeps its answer while the book is open.
  const analysisKey = useMemo(() => {
    const place = selection?.passage(selection.back, 0, 0);
    return place && selection ? `${selection.cfi.split("!")[0]}|${place.position}|${place.sentence}` : "";
  }, [selection]);
  const analysis = analysisKey ? sentenceAnalysis.entries[analysisKey] : undefined;
  function analyzeSentence() {
    if (!selection || !analysisKey || (analysis && !analysis.error)) return;
    void sentenceAnalysis.start(analysisKey, selection.surface, (before, after) => selection.passage(selection.back, before, after));
  }
  const storySoFar = useStorySoFar(ai);
  const [recapOpen, setRecapOpen] = useState(false);
  const quiz = useChapterQuiz(ai);
  const [quizOpen, setQuizOpen] = useState(false);
  const [quizSetup, setQuizSetup] = useState<{ scopes: QuizScopes | null; questions: number }>();
  const { offer: quizOffer, dismiss: dismissQuizOffer, turning: turningPage } = useQuizOffer(async () =>
    !!(await invoke<{ quiz_offer?: boolean }>("reader_ai_options", { tool: "claude" })).quiz_offer);
  const readChapters = () => (book.current ? new Chapters(book.current as unknown as ChapterBook, chapters) : null);
  function openQuiz() {
    const view = rendition.current;
    setQuizSetup(undefined);
    void Promise.all([
      view ? readChapters()?.read(view) : null,
      invoke<{ quiz_questions?: number }>("reader_ai_options", { tool: "claude" }).catch(() => null),
    ]).catch(() => [null, null] as const).then(([scopes, options]) => setQuizSetup({ scopes: scopes ?? null, questions: options?.quiz_questions ?? 5 }));
    dismissQuizOffer();
    setQuizOpen(true);
    setRecapOpen(false);
    setPassagesOpen(false);
    setHistoryOpen(false);
  }
  const lookupGeneration = useRef(0);
  const dictionaryPopup = useRef<HTMLElement | null>(null);
  const dismissDictionary = () => { lookupGeneration.current++; setDictionaryOpen(false); };
  useEffect(() => {
    if (!dictionaryOpen) return;
    const outside = (event: PointerEvent) => {
      if (!dictionaryPopup.current?.contains(event.target as Node)) { lookupGeneration.current++; setDictionaryOpen(false); }
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [dictionaryOpen]);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [lookupCount, setLookupCount] = useState<number | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  async function recordLookup(
    entries: ChunkDictionaryEntry[],
    surface: string,
    generation: number,
    anchor?: { cfi: string; sentence: string },
    activityGeneration?: Promise<unknown>,
  ) {
    if (entries.length === 0 || generation !== lookupGeneration.current) return;
    // Multiple senses can share an identity. Different headwords/readings remain unresolved.
    const first = entries[0];
    const reliable = entries.every(
      (entry) => entry.term === first.term && entry.reading === first.reading,
    );
    try {
      const dictionaryId = reliable ? await portableDictionaryId(first.provenance) : null;
      if (generation !== lookupGeneration.current) return;
      const epoch = await activityGeneration;
      if (generation !== lookupGeneration.current) return;
      const count = await invoke<number | null>("record_lookup_history", {
        request: {
          activityDay: localDay(new Date()),
          ...(typeof epoch === "string" ? {activityGeneration: epoch} : {}),
          surface,
          entryId: null,
          headword: reliable ? first.term : null,
          reading: reliable ? first.reading : null,
          dictionaryId,
          bookId: anchor ? bookId : null,
          locationCfi: anchor?.cfi ?? "",
          sentence: anchor?.sentence ?? "",
        },
      });
      if (generation === lookupGeneration.current) setLookupCount(count);
    } catch (reason) {
      if (generation === lookupGeneration.current)
        setHistoryError(`Could not record lookup history: ${String(reason)}`);
    }
  }

  async function lookupDictionary(query: string) {
    const generation = ++lookupGeneration.current;
    const activityGeneration = invoke<unknown>("get_reading_activity_generation").catch(() => undefined);
    setDictionaryQuery(query);
    setDictionaryOpen(true);
    setDictionaryError(null);
    setSelection(null);
    setLookupCount(null);
    setHistoryError(null);
    setDictionaryEntries([]);
    try {
      const response = await invoke<ChunkLookupResponse>("lookup_dictionary", { query });
      const entries = response.groups.flatMap(group => group.matches.map(match => match.entry));
      if (generation === lookupGeneration.current) {
        setDictionaryEntries(entries);
        await recordLookup(entries, query, generation, undefined, activityGeneration);
      }
    } catch (reason) {
      if (generation === lookupGeneration.current) {
        setDictionaryEntries([]);
        setDictionaryError(`Dictionary lookup failed: ${String(reason)}`);
      }
    }
  }

  async function lookupTarget(text: string, offset: number, cfi: string, passage: ReadPassage) {
    const generation = ++lookupGeneration.current;
    const activityGeneration = invoke<unknown>("get_reading_activity_generation").catch(() => undefined);
    setLookupCount(null);
    setHistoryError(null);
    setSelection({ surface: japaneseWordAt(text, offset), cfi, passage, back: 0 });
    setSentence(sentenceAt(text, offset));
    setPassageNote("");
    setPassageMessage(null);
    setDictionaryEntries([]);
    try {
      const response = await invoke<ChunkLookupResponse>("lookup_reader_text", {
        request: { text, offset },
      });
      const { target } = response;
      const entries = response.groups.flatMap(group => group.matches.map(match => match.entry));
      if (generation !== lookupGeneration.current) return;
      setSelection({ surface: target.surface, cfi, passage, back: Math.max(0, offset - response.matchedSpan.start) });
      setDictionaryQuery(target.surface);
      setDictionaryOpen(true);
      setDictionaryError(null);
      if (generation === lookupGeneration.current) {
        setDictionaryEntries(entries);
        await recordLookup(entries, target.surface, generation, {
          cfi,
          sentence: sentenceAt(text, offset),
        }, activityGeneration);
      }
    } catch (reason) {
      if (generation !== lookupGeneration.current) return;
      setDictionaryOpen(true);
      setDictionaryQuery(japaneseWordAt(text, offset));
      setDictionaryError(String(reason));
    }
  }

  async function savePassage() {
    const target = selection;
    if (!target) return;
    setSavingPassage(true); setPassageMessage(null);
    try {
      const entry = dictionaryEntries[0];
      await invoke("save_passage", { request: { bookId, surface: target.surface, headword: entry?.term ?? null, reading: entry?.reading ?? null, sentence, note: passageNote, locationCfi: target.cfi } });
      setPassageMessage("Passage saved. Duplicate saves keep your existing bookmark and edits.");
    } catch (reason) { setPassageMessage(`Could not save passage: ${String(reason)}`); }
    finally { setSavingPassage(false); }
  }

  // epub.js reports relocation on an animation frame, after display/turn resolves.
  // Expire intent after that frame so a no-op/failed turn cannot arm a later reflow.
  async function navigate(view: Rendition, action: () => Promise<unknown>) {
    if (rendition.current !== view || suppressPosition.current) return;
    // Rapid turns share the in-flight intent rather than being dropped.
    const intent = navigationIntent.current?.view === view ? navigationIntent.current : { view, pending: true, active: 0 };
    intent.pending = true;
    intent.active++;
    navigationIntent.current = intent;
    positionSync.current?.navigate();
    try {
      await action();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    } finally {
      if (--intent.active === 0 && navigationIntent.current === intent) navigationIntent.current = null;
    }
  }

  async function advance() {
    const view = rendition.current;
    if (!view) return;
    const recordCharacters = prepareActivityAdvance.current();
    const turned = turningPage(fixed || !chaptersReady ? null : readChapters(), view, () => rendition.current === view);
    try {
      await navigate(view, () => turnReaderPage(view, "next", {
        location: () => view.currentLocation(),
        nextSection: async (index) => {
          if (rendition.current !== view) return;
          const next = book.current?.spine.get(index)?.next();
          if (next?.href) {
            if (navigationIntent.current?.view === view) navigationIntent.current.pending = true;
            await view.display(next.href);
          }
        },
      }));
      recordCharacters();
      turned();
    } catch (reason) {
      setError(`Could not turn the page: ${String(reason)}`);
    }
  }

  async function retreat() {
    try {
      const view = rendition.current;
      if (view) await navigate(view, () => turnReaderPage(view, "previous"));
    } catch (reason) {
      setError(`Could not turn the page: ${String(reason)}`);
    }
  }

  async function jump(view: Rendition, target: string, back = false) {
    if (suppressPosition.current || navigationIntent.current || rendition.current !== view) return;
    const from = latestLocation.current;
    await navigate(view, () => view.display(target));
    if (rendition.current !== view) return;
    if (back) setJumps(stack => stack.slice(0, -1));
    else if (from && from !== latestLocation.current) setJumps(stack => [...stack.slice(-19), from]);
  }

  function jumpBack() {
    const view = rendition.current;
    if (view && jumps.length && !busy) void jump(view, jumps[jumps.length - 1], true).catch(e => setError(String(e)));
  }

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      closeReaderMenus(event.target as Node);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);

  useEffect(() => {
    const element = host.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const view = rendition.current;
      if (!busy && view && element.clientWidth && element.clientHeight)
        view.resize(element.clientWidth, element.clientHeight, latestLocation.current ?? undefined);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [busy]);

  useEffect(() => {
    if (!full) return;
    // Keep the chrome-free layout available in browser previews too.
    let disposed = false;
    let entered = false;
    if ("__TAURI_INTERNALS__" in window) {
      const app = getCurrentWindow();
      void app.isFullscreen().then(async already => {
        if (already || disposed) return;
        await app.setFullscreen(true);
        if (disposed) await app.setFullscreen(false);
        else entered = true;
      }).catch(() => { /* WebView still has the distraction-free layout. */ });
      return () => {
        disposed = true;
        if (entered) void app.setFullscreen(false).catch(() => {});
      };
    }
  }, [full]);

  useEffect(() => () => { positionSync.current = null; }, []);

  useEffect(() => {
    let disposed = false;
    let opening = true;
    let poll: ReturnType<typeof setInterval> | undefined;
    const refresh = () => { if (!disposed && document.visibilityState === "visible") void positionSync.current?.refresh(); };
    const resumeCfi = latestLocation.current;
    const open = async () => {
      try {
        const selected = await invoke<ReaderBook | null>("get_reader_book", { bookId });
        if (!selected) throw new Error("This book is no longer in the catalog.");
        if (disposed || !host.current) return;
        setChapterPending(false);
        setProgress(null);
        setBusy(true);
        setActivityReady(false);
        setReaderBook(selected);
        const existingSync = positionSync.current;
        const saved = existingSync?.snapshot ?? await invoke<PositionSnapshot>("get_reader_position", { bookId });
        if (disposed || !host.current) return;
        const sync: PositionSync = existingSync ?? new PositionSync(saved,
          () => invoke<PositionSnapshot>("get_reader_position", { bookId }),
          (locationCfi, expectedToken) => invoke<PositionSnapshot>("save_reader_position", { bookId, locationCfi, expectedToken }),
          next => { if (positionSync.current === sync) setRemotePosition(next); },
          reason => { if (positionSync.current === sync) setError(`Could not sync reading position: ${String(reason)}`); },
          async next => {
            const currentView = rendition.current;
            if (!currentView) throw new Error("Reader is not ready.");
            suppressPosition.current = true;
            try { await currentView.display(next.locationCfi ?? undefined); }
            finally { suppressPosition.current = false; }
          });
        positionSync.current = sync;
        const instance = ePub(convertFileSrc(selected.filePath));
        book.current = instance;
        void instance.loaded?.navigation.then((navigation) => {
          if (!disposed) { setChapters(navigation.toc); setChaptersReady(true); }
        }).catch(() => { if (!disposed) setChaptersReady(true); });
        // Wait until epub.js has parsed the package before creating the rendition.
        // In particular, manga commonly declares a fixed (pre-paginated) layout,
        // SVG pages, spreads, and its own page progression direction. Forcing the
        // reflowable/RTL defaults here breaks those publications.
        await instance.opened;
        if (disposed || !host.current) return;
        fixedLayout.current = instance.packaging.metadata.layout === "pre-paginated";
        setFixed(fixedLayout.current);
        instance.spine.hooks.content.register((doc: Document) => {
          applyReaderWriting(doc, writing, fixedLayout.current);
          if (!fixedLayout.current) applyTypography(doc, typography);
          applyReaderFurigana(doc, hideFurigana, fixedLayout.current);
        });
        host.current.style.maxWidth = !fixedLayout.current && writing === "horizontal-tb" ?
          { narrow: "80rem", normal: "64rem", wide: "50rem" }[typography.margin] : "none";
        host.current.parentElement!.style.padding = fixedLayout.current ? "0" :
          { narrow: "0", normal: "8px", wide: "min(4vw, 48px)" }[typography.margin];
        const view = instance.renderTo(host.current, { ...readerRenditionOptions(), ...(!fixedLayout.current ? { flow: "paginated", defaultDirection: "ltr", spread: "none" } : {}) });
        rendition.current = view;
        let characterIndexReady = false;
        const updateProgress = (location: ProgressLocation) => {
          setProgress(characterIndexReady ? readerProgress(location, instance.locations) : null);
        };
        // Opening and saving CFIs need not wait for the sequential text index.
        if (!fixedLayout.current && instance.locations) {
          void instance.locations.generate(150).then((positions) => {
            if (disposed) return;
            characterIndexReady = positions.length > 1;
            updateProgress((view.currentLocation() as ProgressLocation) ?? {});
          }).catch(() => { /* Reading remains available if indexing fails. */ });
        }
        view.on("relocated", (location) => {
          if (disposed) return;
          updateProgress(location as ProgressLocation);
          const position = location as { start?: { cfi?: string } };
          const cfi = position.start?.cfi;
          if (!cfi) return;
          latestLocation.current = cfi;
          const intent = navigationIntent.current;
          if (!opening && !suppressPosition.current && intent?.view === view && intent.pending) {
            intent.pending = false;
            positionSync.current?.save(cfi);
          }
        });
        view.on("rendered", () => {
          if (disposed) return;
          applyAppearance(view, theme, fontSize, fixedLayout.current);
          attachDictionaryHandlers(view, dictionaryEnabled, dictionaryModifier, lookupTarget, () => {
            dismissDictionary();
            closeReaderMenus();
          }, setImage);
        });
        for (const event of ["keydown", "keyup"]) {
          view.on(event, e => { if (!disposed) keys.current(e as KeyboardEvent); });
        }
        applyAppearance(view, theme, fontSize, fixedLayout.current);
        await view.display(resumeCfi ?? initialCfi ?? saved.locationCfi ?? undefined);
        if (disposed) return;
        opening = false;
        if (initialCfi && !existingSync && !resumeCfi) positionSync.current?.save(initialCfi);
        if (existingSync) refresh();
        poll = setInterval(refresh, 5000);
        window.addEventListener("focus", refresh);
        document.addEventListener("visibilitychange", refresh);
        const completed = await invoke<boolean>("record_reader_open", { bookId });
        if (!disposed) { setFinished(completed); setBusy(false); setActivityReady(true); }
      } catch (reason) {
        if (!disposed) {
          setError(
            `This EPUB could not be opened. It may be malformed, DRM-protected, or no longer available. ${String(reason)}`,
          );
          setBusy(false);
        }
      }
    };
    void open();
    return () => {
      disposed = true;
      clearInterval(poll);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      navigationIntent.current = null;
      rendition.current?.destroy();
      book.current?.destroy();
      rendition.current = null;
      book.current = null;
      fixedLayout.current = false;
    };
    // Writing mode recreates pagination at the saved CFI; other appearance changes apply below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, writing, hideFurigana, typography]);

  useEffect(() => {
    localStorage.setItem(READER_THEME_KEY, theme);
    if (rendition.current) applyAppearance(rendition.current, theme, fontSize, fixedLayout.current);
  }, [theme, fontSize]);
  useEffect(() => {
    localStorage.setItem("tmw-reader-font-size", String(fontSize));
  }, [fontSize]);
  useEffect(() => { localStorage.setItem("tmw-dictionary-enabled", String(dictionaryEnabled)); void invoke("set_app_setting", { key: "reader_dictionary_enabled", value: String(dictionaryEnabled) }); }, [dictionaryEnabled]);
  useEffect(() => { localStorage.setItem("tmw-dictionary-modifier", dictionaryModifier); void invoke("set_app_setting", { key: "reader_dictionary_modifier", value: dictionaryModifier }); }, [dictionaryModifier]);
  function toggleFurigana() {
    peek.setActive(false);
    localStorage.setItem(READER_FURIGANA_KEY, String(!hideFurigana));
    setHideFurigana(!hideFurigana);
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.type === "keyup") {
        if (key === "r") peek.setActive(false);
        return;
      }
      if (dictionaryOpen && analysisKey && event.ctrlKey && key === "enter" && !event.isComposing) {
        event.preventDefault();
        // The search box would otherwise start a new lookup.
        event.stopPropagation();
        if (!event.repeat) analyzeSentence();
        return;
      }
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || image || help.current?.open) return;
      const target = event.target as HTMLElement | null;
      const opened = document.querySelector<HTMLDetailsElement>(".desktop-reader details[open]");
      if (key === "escape") {
        event.preventDefault();
        if (event.repeat) return;
        if (dictionaryOpen) dismissDictionary();
        else if (dictionaryManagerOpen) setDictionaryManagerOpen(false);
        else if (historyOpen) setHistoryOpen(false);
        else if (passagesOpen) setPassagesOpen(false);
        else if (recapOpen) setRecapOpen(false);
        else if (quizOpen) setQuizOpen(false);
        else if (quizOffer) dismissQuizOffer();
        else if (opened) opened.open = false;
        else if (full) setFull(false);
        else onClose();
        return;
      }
      if (target?.closest?.("input,textarea,select,[contenteditable]") ||
          dictionaryManagerOpen || historyOpen || passagesOpen || recapOpen || quizOpen || dictionaryOpen ||
          (key === " " && target?.closest?.("button,summary,a"))) return;
      const vertical = writing === "vertical-rl";
      if (key === "pagedown" || key === " " || key === (vertical ? "arrowleft" : "arrowright")) void advance();
      else if (key === "pageup" || key === (vertical ? "arrowright" : "arrowleft")) void retreat();
      else if (event.repeat) return;
      else if (key === "f11") setFull(value => !value);
      else if (key === "?") help.current?.showModal();
      else if (key === "f" && !fixed) toggleFurigana();
      else if (key === "r" && hideFurigana && !fixed) peek.setActive(true);
      else if (key === "j") jumpBack();
      else if (key === "t") {
        const picker = document.querySelector<HTMLDetailsElement>(".desktop-reader .reader-chapter-picker");
        if (picker) { picker.open = !picker.open; picker.querySelector("summary")?.focus(); }
      } else if (key === "d") {
        lookupGeneration.current++;
        setSelection(null);
        setDictionaryEntries([]);
        setDictionaryQuery("");
        setDictionaryError(null);
        setHistoryError(null);
        setLookupCount(null);
        setDictionaryOpen(true);
      } else return;
      event.preventDefault();
    };
    keys.current = onKey;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
    };
  });

  return (
    <main
      style={{ background: readerThemes[theme].background, color: readerThemes[theme].foreground,
        colorScheme: readerThemes[theme].dark ? "dark" : "light",
        "--reader-background": readerThemes[theme].background,
        "--reader-foreground": readerThemes[theme].foreground } as CSSProperties}
      className={`desktop-reader ${full ? "reader-full" : ""} fixed inset-0 z-50 flex flex-col ${readerThemes[theme].dark ? "bg-stone-950 text-stone-100" : "bg-stone-100 text-stone-900"}`}
      aria-label="EPUB reader"
    >
      {image && <Illustration src={image} dismiss={() => setImage(undefined)} />}
      <dialog ref={help} aria-label="Reader shortcuts" className="reader-help">
        <h2 className="mb-4 text-lg font-semibold">Reader shortcuts</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt>← / →</dt><dd>Turn pages in reading direction</dd>
          <dt>Space / PgDn</dt><dd>Next page</dd>
          <dt>PgUp</dt><dd>Previous page</dd>
          <dt>T / J</dt><dd>Chapters / Jump back</dd>
          <dt>F / Hold R</dt><dd>Hide or show furigana / Peek</dd>
          <dt>D</dt><dd>Search dictionary</dd>
          <dt>Ctrl+Enter</dt><dd>Analyze the looked-up word's sentence with AI</dd>
          <dt>F11</dt><dd>Toggle fullscreen</dd>
          <dt>?</dt><dd>Show shortcuts</dd>
          <dt>Esc</dt><dd>Dismiss, exit fullscreen or close book</dd>
        </dl>
        <button className="reader-control mt-4" onClick={() => help.current?.close()}>Close shortcuts</button>
      </dialog>
      {remotePosition && <div role="status" className="flex flex-wrap items-center gap-3 border-b p-3">
        <span>Reading position updated on another device.</span>
        <button className="reader-control" disabled={!remotePosition.locationCfi} onClick={() => {
          const sync = positionSync.current;
          if (!sync || !rendition.current) return;
          suppressPosition.current = true;
          void sync.follow(async next => {
            await rendition.current?.display(next.locationCfi ?? undefined);
          }).then(() => {
            setRemotePosition(null);
          }).catch(reason => setError(String(reason))).finally(() => { suppressPosition.current = false; });
        }}>Go to synced position</button>
        <button className="reader-control" onClick={() => {
          const cfi = latestLocation.current;
          if (cfi) void positionSync.current?.keep(cfi).then(() => setRemotePosition(null)).catch(reason => setError(String(reason)));
        }}>Keep this position</button>
      </div>}
      <header
        style={{ background: readerThemes[theme].background }}
        className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-3 ${readerThemes[theme].dark ? "border-white/10 bg-stone-900" : "border-stone-300 bg-white"}`}
      >
        <div className="min-w-0 flex-1 basis-64">
          <p className="truncate font-medium" title={readerBook?.title}>{readerBook?.title ?? "Opening book…"}</p>
          {progress !== null && !busy && !error && (
            <p
              className="text-xs tabular-nums opacity-60"
              aria-label={`Book progress: approximately ${progress.toFixed(1)} percent`}
              title="Estimated from character position across the whole book."
            >
              ≈ {progress.toFixed(1)}% read
            </p>
          )}
        </div>
        <div className="reader-toolbar-actions flex flex-wrap items-center gap-2">
          <ChapterPicker overlay background={readerThemes[theme].background} chapters={chapters} ready={chaptersReady} pending={busy || chapterPending}
            onJump={(href) => {
              const view = rendition.current;
              if (!view || chapterPending) return;
              lookupGeneration.current++;
              setDictionaryOpen(false);
              setChapterPending(true);
              void jump(view, href).catch((reason) => {
                if (rendition.current === view) setError(`Could not open chapter: ${String(reason)}`);
              }).finally(() => { if (rendition.current === view) setChapterPending(false); });
            }} />
          {!fixed && <ReaderMenu label="✦ AI" title="AI help">
            <button className="reader-menu-item" disabled={busy || !!error} aria-expanded={recapOpen}
              onClick={() => { closeReaderMenus(); setRecapOpen((value) => !value); setPassagesOpen(false); setHistoryOpen(false); setQuizOpen(false); }}>
              Story so far
            </button>
            <button className="reader-menu-item" disabled={busy || !!error} aria-expanded={quizOpen}
              onClick={() => { closeReaderMenus(); if (quizOpen) setQuizOpen(false); else openQuiz(); }}>
              Chapter quiz
            </button>
            <p className="reader-menu-note">To explain a sentence, {dictionaryModifier === "alt" ? "Alt" : "Ctrl"}-click a word in it.</p>
          </ReaderMenu>}
          <ReaderMenu label="Aa" title="Text and appearance">
            <div className="reader-menu-row">
              <span>Text size</span>
              <div className="flex items-center" role="group" aria-label="Text size">
                <button className="reader-control" onClick={() => setFontSize((size) => Math.max(FONT_MIN, size - 10))}
                  aria-label="Decrease font size" title="Decrease text size" disabled={fontSize <= FONT_MIN}>A−</button>
                <span className="w-12 text-center text-xs tabular-nums">{fontSize}%</span>
                <button className="reader-control" onClick={() => setFontSize((size) => Math.min(FONT_MAX, size + 10))}
                  aria-label="Increase font size" title="Increase text size" disabled={fontSize >= FONT_MAX}>A+</button>
              </div>
            </div>
            <label className="reader-menu-row">
              <span>Theme</span>
              <select className="reader-control" aria-label="Reading theme" value={theme}
                style={{ colorScheme: readerThemes[theme].dark ? "dark" : "light" }}
                onChange={(event) => setTheme(readerTheme(event.target.value, "dark"))}>
                {Object.entries(readerThemes).map(([value, palette]) => <option key={value} value={value}>{palette.label}</option>)}
              </select>
            </label>
            <label className="reader-menu-row">
              <span>Direction</span>
              <select className="reader-control" aria-label="Writing direction" value={writing}
                onChange={(event) => { localStorage.setItem(READER_WRITING_KEY, event.target.value); setWriting(readerWriting(event.target.value)); }}>
                <option value="horizontal-tb">Horizontal</option>
                <option value="vertical-rl">Vertical</option>
              </select>
            </label>
            <label className="reader-menu-row"><span>Hide furigana</span><input type="checkbox" checked={hideFurigana} onChange={toggleFurigana} /></label>
            {!fixed && <div className="reader-menu-group reader-menu-type"><TypographyControls value={typography} change={setTypography} /></div>}
          </ReaderMenu>
          <ReaderMenu label="More" title="More">
            <button className="reader-menu-item" aria-expanded={passagesOpen}
              onClick={() => { closeReaderMenus(); setPassagesOpen((value) => !value); setRecapOpen(false); setQuizOpen(false); }}>
              Saved passages
            </button>
            <button className="reader-menu-item" aria-expanded={historyOpen}
              onClick={() => { closeReaderMenus(); setHistoryOpen((value) => !value); setPassagesOpen(false); setRecapOpen(false); setQuizOpen(false); }}>
              Lookup history
            </button>
            <div className="reader-menu-group">
              {!busy && !error && <div className="reader-menu-row"><span>Status</span><ReadingStatus compact key={statusRevision} bookId={bookId} onChanged={() => { void invoke<{status: string}>("get_reading_state", { bookId }).then(state => setFinished(state.status === "finished")); }} /></div>}
              <button className="reader-menu-item" disabled={busy} aria-pressed={finished}
                onClick={() => {
                  void invoke("set_reader_finished", { bookId, finished: !finished })
                    .then(() => { setFinished(!finished); setStatusRevision(value => value + 1); })
                    .catch((reason) => setError(String(reason)));
                }}>
                {finished ? "Finished · Mark unfinished" : "Mark finished"}
              </button>
            </div>
            <div className="reader-menu-group">
              <label className="reader-menu-row"><span>Look up clicked words</span><input type="checkbox" checked={dictionaryEnabled} onChange={() => setDictionaryEnabled((value) => !value)} /></label>
              <label className="reader-menu-row">
                <span>Look up with</span>
                <select className="reader-control" value={dictionaryModifier} onChange={(event) => setDictionaryModifier(event.target.value === "ctrl" ? "ctrl" : "alt")}>
                  <option value="alt">Alt-click</option>
                  <option value="ctrl">Ctrl-click</option>
                </select>
              </label>
              <button className="reader-menu-item" aria-expanded={dictionaryManagerOpen} onClick={() => { closeReaderMenus(); setDictionaryManagerOpen(value => !value); }}>Manage dictionaries</button>
            </div>
            <div className="reader-menu-group">
              <button className="reader-menu-item" onClick={() => { closeReaderMenus(); help.current?.showModal(); }}>Keyboard shortcuts</button>
            </div>
          </ReaderMenu>
          <button className="reader-control" title="Close reader (Esc)" onClick={onClose}>
            Close
          </button>
        </div>
      </header>
      <section className="relative min-h-0 flex-1">
        <div
          ref={host}
          style={{ background: readerThemes[theme].background }}
          className={`h-full w-full mx-auto ${readerThemes[theme].dark ? "bg-stone-950" : "bg-stone-100"}`}
        />
        {busy && !error && (
          <p className="absolute inset-0 grid place-items-center">Opening EPUB…</p>
        )}
        {error && (
          <div className="absolute inset-0 grid place-items-center p-6">
            <div className="max-w-lg rounded-xl border border-red-400/30 bg-red-950/30 p-5 text-center text-red-100">
              <p>{error}</p>
              <button className="mt-4 rounded border border-red-200/50 px-4 py-2" onClick={onClose}>
                Return to library
              </button>
            </div>
          </div>
        )}
        {dictionaryOpen && (
          <aside
            style={{ background: readerThemes[theme].background, color: readerThemes[theme].foreground }}
            className={`dictionary-popup ${analysis ? "dictionary-popup-wide" : ""} ${readerThemes[theme].dark ? "bg-stone-900 text-stone-100" : "bg-white text-stone-900"}`}
            ref={dictionaryPopup}
            aria-label="Offline dictionary"
          >
            <div className="flex items-center gap-2">
              <input
                className="dictionary-input"
                value={dictionaryQuery}
                onChange={(event) => setDictionaryQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void lookupDictionary(dictionaryQuery);
                }}
                autoFocus
              />
              <button
                className="reader-control"
                onClick={() => void lookupDictionary(dictionaryQuery)}
              >
                Look up
              </button>
              <button className="reader-control" onClick={() => setDictionaryOpen(false)}>
                ×
              </button>
            </div>
            {analysisKey && !analysis && (
              <div className="mt-3">
                <button className="reader-control" title="Explain this sentence and word (Ctrl+Enter)" onClick={analyzeSentence}>
                  ✦ Analyze with AI
                </button>
              </div>
            )}
            {analysis && <SentenceAnalysis key={analysisKey} analysis={analysis} onAsk={question => void sentenceAnalysis.ask(analysisKey, analysis, question)} onCancel={sentenceAnalysis.cancel} onRetry={analyzeSentence} />}
            {dictionaryError && <p className="mt-3 text-sm text-red-400">{dictionaryError}</p>}
            {lookupCount !== null && (
              <p className="mt-2 text-xs opacity-70">
                Looked up {lookupCount} {lookupCount === 1 ? "time" : "times"} in retained history
              </p>
            )}
            {historyError && (
              <p role="alert" className="mt-2 text-sm text-amber-400">
                {historyError}
              </p>
            )}
            {!dictionaryError && dictionaryEntries.length === 0 && (
              <p className="mt-3 text-sm opacity-70">
                No imported dictionary match found. Import or enable a local Yomitan ZIP in Manage dictionaries.
              </p>
            )}
            {dictionaryEntries.map((entry) => (
              <article key={`${entry.provenance.source}:${entry.id}`} className="mt-3 border-t border-current/15 pt-2">
                <div className="font-medium">{entry.term} <span className="text-sm opacity-70">{entry.reading}</span></div>
                <div className="text-xs opacity-60">{entry.provenance.title}</div>
                <DictionaryGlossary entry={entry} />
              </article>
            ))}
            {selection && (
              <div className="mt-4 space-y-2 border-t border-current/15 pt-3">
                <label className="block text-sm">
                  Sentence
                  <textarea
                    className="dictionary-input w-full"
                    maxLength={4000}
                    value={sentence}
                    onChange={(event) => setSentence(event.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  Optional note
                  <input
                    className="dictionary-input w-full"
                    maxLength={2000}
                    value={passageNote}
                    onChange={(event) => setPassageNote(event.target.value)}
                  />
                </label>
                <button
                  className="reader-control"
                  disabled={savingPassage}
                  onClick={() => void savePassage()}
                >
                  {savingPassage ? "Saving…" : "Save passage"}
                </button>
                {passageMessage && (
                  <p role="status" className="text-sm">
                    {passageMessage}
                  </p>
                )}
              </div>
            )}
          </aside>
        )}
        {passagesOpen && (
          <aside
            style={{ background: readerThemes[theme].background }}
            className={`absolute inset-y-0 right-0 z-10 w-full max-w-xl overflow-y-auto p-5 ${readerThemes[theme].dark ? "bg-stone-900" : "bg-white"}`}
          >
            <button className="reader-control mb-4" onClick={() => setPassagesOpen(false)}>
              Close passages
            </button>
            <SavedPassages
              bookId={bookId}
              onJump={async (_passage, cfi) => {
                if (!rendition.current) throw new Error("Reader is not ready.");
                const view = rendition.current;
                await jump(view, cfi);
                setPassagesOpen(false);
              }}
            />
          </aside>
        )}
        {recapOpen && (
          <aside
            style={{ background: readerThemes[theme].background }}
            className={`absolute inset-y-0 right-0 z-10 w-full max-w-xl overflow-y-auto p-5 ${readerThemes[theme].dark ? "bg-stone-900" : "bg-white"}`}
          >
            <button className="reader-control mb-4" onClick={() => setRecapOpen(false)}>
              Close recap
            </button>
            <StorySoFar state={storySoFar.state} onStart={() => void storySoFar.start(pageStart(rendition.current), progress)} onCancel={storySoFar.cancel} />
          </aside>
        )}
        {quizOpen && (
          <aside
            style={{ background: readerThemes[theme].background }}
            className={`absolute inset-y-0 right-0 z-10 w-full max-w-xl overflow-y-auto p-5 ${readerThemes[theme].dark ? "bg-stone-900" : "bg-white"}`}
          >
            <button className="reader-control mb-4" onClick={() => setQuizOpen(false)}>
              Close quiz
            </button>
            <ChapterQuiz quiz={quiz} scopes={quizSetup?.scopes} questions={quizSetup?.questions ?? 5} />
          </aside>
        )}
        {quizOffer && !quizOpen && !busy && <QuizOffer chapter={quizOffer} onDismiss={dismissQuizOffer}
          onAccept={() => { openQuiz(); void quiz.start(quizOffer); }} />}
        {historyOpen && (
          <aside
            style={{ background: readerThemes[theme].background }}
            className={`absolute inset-y-0 right-0 z-20 w-full max-w-xl overflow-y-auto p-5 ${readerThemes[theme].dark ? "bg-stone-900" : "bg-white"}`}
          >
            <button className="reader-control mb-4" onClick={() => setHistoryOpen(false)}>
              Close history
            </button>
            <LookupHistory
              onJump={async (targetBookId, cfi) => {
                if (targetBookId !== bookId) {
                  onHistoryJump(targetBookId, cfi);
                  return;
                }
                if (!rendition.current) throw new Error("Reader is not ready.");
                const view = rendition.current;
                await jump(view, cfi);
                setHistoryOpen(false);
              }}
            />
          </aside>
        )}
      </section>
      <footer
        style={{ background: readerThemes[theme].background }}
        className={`flex shrink-0 justify-between border-t p-3 ${readerThemes[theme].dark ? "border-white/10 bg-stone-900" : "border-stone-300 bg-white"}`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button className="reader-control" onClick={() => setFull(!full)}>{full ? "Exit fullscreen" : "Fullscreen"}</button>
          {hideFurigana && !fixed && <PeekButton {...peek} />}
          {!!jumps.length && <button className="reader-control" onClick={jumpBack}>Jump back</button>}
        </div>
        <nav className="flex items-center gap-2" aria-label="Page navigation">
          <button className="reader-control" aria-label={writing === "vertical-rl" ? "Next page" : "Previous page"} disabled={!!error || busy}
            onClick={() => void (writing === "vertical-rl" ? advance() : retreat())}>
            {writing === "vertical-rl" ? "← Next" : "← Previous"}
          </button>
          <button className="reader-control" aria-label={writing === "vertical-rl" ? "Previous page" : "Next page"} disabled={!!error || busy}
            onClick={() => void (writing === "vertical-rl" ? retreat() : advance())}>
            {writing === "vertical-rl" ? "Previous →" : "Next →"}
          </button>
        </nav>
      </footer>
      {dictionaryManagerOpen && <aside className="absolute inset-4 z-50 overflow-auto rounded-xl bg-stone-900 p-4 text-stone-100" aria-label="Dictionary management">
        <button className="reader-control" onClick={() => setDictionaryManagerOpen(false)}>Close dictionary management</button>
        <DictionaryManager />
      </aside>}
    </main>
  );
}

function applyTypography(doc: Document, typography: Typography) {
  const family = typography.font === "mincho" ? "Yu Mincho, MS Mincho, serif" : "Yu Gothic UI, Yu Gothic, Meiryo, sans-serif";
  const style = doc.createElement("style");
  style.setAttribute("data-tmw-type", "");
  style.textContent = "body, body * {font-family:" + family + " !important;} " +
    "body, p, div, li, blockquote, span {line-height:" + lineHeight(typography, "1.85") + " !important;}";
  (doc.head ?? doc.documentElement).append(style);
}

function applyAppearance(rendition: Rendition, theme: Theme, fontSize: number, fixedLayout: boolean) {
  rendition.themes.default({
    html: {
      "background-color": `${readerThemes[theme].background} !important`,
    },
    body: fixedLayout ? {
      "background-color": `${readerThemes[theme].background} !important`,
      background: `${readerThemes[theme].background} !important`,
    } : {
      "background-color": `${readerThemes[theme].background} !important`,
      background: `${readerThemes[theme].background} !important`,
      color: `${readerThemes[theme].foreground} !important`,
    },
  });
  (rendition.getContents?.() as unknown as Array<{ document: Document }> | undefined)?.forEach((content) => applyReaderColors(content.document, theme, fixedLayout));
  if (!fixedLayout) rendition.themes.fontSize(`${fontSize}%`);
}

function attachDictionaryHandlers(
  rendition: Rendition,
  enabled: boolean,
  modifier: "alt" | "ctrl",
  lookup: (text: string, offset: number, cfi: string, passage: ReadPassage) => Promise<void>,
  dismiss: () => void,
  showImage: (src: string) => void,
) {
  for (const content of rendition.getContents?.() ?? []) {
    const document = content.document;
    if (document.documentElement.dataset.tmwDictionaryBound === "true") continue;
    document.documentElement.dataset.tmwDictionaryBound = "true";
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("click", (event) => {
      const element = event.target as Element | null;
      const src = element?.closest && illustrationSource(element);
      if (src) { event.preventDefault(); showImage(src); return; }
      if (!enabled) return;
      if (!(modifier === "alt" ? event.altKey : event.ctrlKey)) return;
      const point = caretAt(document, event.clientX, event.clientY, false);
      if (!point) return;
      const block = (point.node.parentElement?.closest("p,div,li,td,h1,h2,h3") ?? point.node.parentElement);
      const target = block ? dictionaryTextAt(block, point.node, point.offset) : null;
      const raw = target?.text ?? point.node.data;
      const offset = target?.offset ?? [...point.node.data.slice(0, point.offset)].length;
      if (japaneseWordAt(raw, offset)) {
        event.preventDefault();
        let cfi = "";
        try { const range = document.createRange(); range.setStart(point.node, point.offset); range.collapse(true); cfi = content.cfiFromRange(range); } catch { /* Excerpts can be saved without an anchor. */ }
        const passage: ReadPassage = (back, before, after) =>
          passageAt(document.body ?? document.documentElement, point.node, point.offset, back, before, after);
        void lookup(raw, offset, cfi, passage);
      }
    }, true);
  }
}
