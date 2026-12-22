import { illustrationSource, loadTypography, usePeek } from "../../../packages/reader-core/comfort";
import { Illustration, PeekButton, TypographyControls } from "../../../packages/reader-core/ComfortControls";
import { READER_FURIGANA_KEY, applyReaderFurigana } from "../../../packages/reader-core/readerFurigana";
import { READER_WRITING_KEY, readerWriting } from "../../../packages/reader-core/readerWriting";
import { READER_THEME_KEY, readerThemes, readerTheme, applyReaderColors } from "../../../packages/reader-core/readerTheme";
import { caretAt } from "../../../packages/reader-core/caret";
import { edgePageTurn, isLookupTap } from "./tap";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties } from "react";
import { type Rendition } from "epubjs";
import { createReaderBook } from "./workerArchive";
import { invoke } from "@tauri-apps/api/core";
import { dictionaryTextAt } from "../../../packages/reader-core/dictionaryText";
import { passageAt, sentenceAt } from "../../../packages/reader-core/passageContext";
import { SentenceAnalysis } from "../../../packages/reader-core/SentenceAnalysis";
import { useSentenceAnalysis } from "../../../packages/reader-core/useSentenceAnalysis";
import { StorySoFar } from "../../../packages/reader-core/StorySoFar";
import { pageStart, useStorySoFar } from "../../../packages/reader-core/useStorySoFar";
import { ChapterQuiz, QuizOffer } from "../../../packages/reader-core/ChapterQuiz";
import { Chapters, type ChapterBook, type QuizScopes } from "../../../packages/reader-core/chapterText";
import { useChapterQuiz } from "../../../packages/reader-core/useChapterQuiz";
import { useQuizOffer } from "../../../packages/reader-core/useQuizOffer";
import { phoneAi } from "./phoneAi";
import { quizOffered, quizQuestions } from "./quizPreferences";
import { readerRenditionOptions } from "../../../packages/reader-core/readerConfig";
import { turnReaderPage, type PageLocation } from "../../../packages/reader-core/readerNavigation";
import { localBook, type LocalBook } from "./localBook";
import { mobileUser, readUserState, saveUserData, type UserState } from "./userData";
import SavedPassages from "./SavedPassages";
import LookupHistory from "./LookupHistory";
import { recordLookup, readerLookupResult, type LookupResult as Result } from "./historyData";
import DictionaryGlossary from "../../../packages/reader-core/DictionaryGlossary";
import DictionaryManager from "../../../packages/reader-core/DictionaryManager";
import { FONT_SIZE_KEY, readerFontSize, prepareReaderDocument } from "./readerPresentation";
import type { LookupResponse } from "../../../packages/reader-core/dictionaryLookup";
import ChapterPicker, { type Chapter } from "../../../packages/reader-core/ChapterPicker";
import { trackAndroidReading, prepareActivityLookup } from "./readingActivity";

/** The pages of the reader menu behind its first one. */
type Panel = "recap" | "quiz" | "look" | "passages" | "history" | "dictionary";
type ReadPassage = (back: number, before: number, after: number) => ReturnType<typeof passageAt>;
type ProgressSession = {
  book: LocalBook;
  dirty: boolean;
  pendingCfi: string;
  syncedCfi: string;
  lastSubmitted: string;
  savingCfi: string;
  conflictCfi: string;
  opening: boolean;
  checking: boolean;
  writing: Promise<void> | null;
  preparing: Promise<UserState> | null;
};

export default function Reader({
  selected,
  onLocalSelection,
  onExit,
}: {
  onExit?: () => void;
  selected?: LocalBook;
  onLocalSelection?: () => void;
}) {
  const [hideFurigana, setHideFurigana] = useState(() => localStorage.getItem(READER_FURIGANA_KEY) === "true");
  const [writing, setWriting] = useState(() => readerWriting(localStorage.getItem(READER_WRITING_KEY)));
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<Rendition | null>(null);
  const [typography, setTypography] = useState(() => loadTypography("mincho"));
  const [fixed, setFixed] = useState(false);
  const [image, setImage] = useState<string>();
  const [jumps, setJumps] = useState<string[]>([]);
  const peek = usePeek(view);
  const generation = useRef(0);
  const edgeTurn = useEffectEvent((direction: "next" | "previous") => { void turn(direction); });
  const invalidateLookup = useEffectEvent(() => { generation.current++; });
  const checkpoint = useRef<() => void>(() => {});
  const anchor = useRef("");
  const repaginating = useRef(false);
  const readerForeground = useRef(true);
  const progressSession = useRef<ProgressSession | null>(null);
  const navigation = useRef<{ rendition: Rendition } | null>(null);
  const checkPosition = useRef<() => void>(() => {});
  const keepPosition = useRef<() => void>(() => {});
  const goToSynced = useRef<() => void>(() => {});
  const [positionConflict, setPositionConflict] = useState("");
  const [syncNotice, setSyncNotice] = useState("");
  const activity = useRef<ReturnType<typeof trackAndroidReading> | null>(null);
  const [fontSize, setFontSize] = useState(() =>
    readerFontSize(localStorage.getItem(FONT_SIZE_KEY)),
  );
  const fontSizeRef = useRef(fontSize);
  const [theme, setTheme] = useState(() => readerTheme(localStorage.getItem(READER_THEME_KEY), "paper"));
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
    localStorage.setItem(READER_THEME_KEY, theme);
    const rendition = view.current;
    const fixed = rendition?.book?.packaging?.metadata?.layout === "pre-paginated";
    (rendition?.getContents?.() as unknown as Array<{ document: Document }> | undefined)?.forEach((content) => applyReaderColors(content.document, theme, fixed));
  }, [theme]);
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const menu = useRef<HTMLDialogElement>(null);
  const swipe = useRef<{ x: number; y: number; id: number } | undefined>(undefined);
  const [panel, setPanel] = useState<Panel | null>(null);
  useEffect(() => { if (menu.current) menu.current.scrollTop = 0; }, [panel]);
  function openMenu() {
    if (menu.current?.open) return;
    checkpoint.current();
    setPanel(null);
    history.pushState({ ...history.state, tmwReaderMenu: true, tmwReaderPanel: false }, "");
    menu.current?.showModal();
  }
  /** Each page has its own history entry, so that Back returns to the menu first. */
  function openPanel(next: Panel) {
    history.pushState({ ...history.state, tmwReaderPanel: true }, "");
    setPanel(next);
  }
  const [stored, setBook] = useState<LocalBook>();
  const book = selected ?? stored;
  // The PC does the work, so only books from its library have AI.
  const ai = useMemo(() => phoneAi(book?.catalog), [book]);
  const sentenceAnalysis = useSentenceAnalysis(ai);
  const storySoFar = useStorySoFar(ai);
  const quiz = useChapterQuiz(ai);
  const [quizScopes, setQuizScopes] = useState<QuizScopes | null>();
  const quizOffer = useQuizOffer(quizOffered);
  const readChapters = (rendition: Rendition) =>
    !fixed && chaptersReady && rendition.book ? new Chapters(rendition.book as unknown as ChapterBook, chapters) : null;
  function openQuiz() {
    const rendition = view.current;
    setQuizScopes(undefined);
    void Promise.resolve(rendition && readChapters(rendition)?.read(rendition)).catch(() => null).then(scopes => setQuizScopes(scopes ?? null));
    quizOffer.dismiss();
    openPanel("quiz");
  }
  const [tapped, setTapped] = useState<{ surface: string; cfi: string; passage: ReadPassage; back: number }>();
  // The same word on the same spot keeps its answer while the book is open.
  const analysisKey = useMemo(() => {
    const place = tapped?.passage(tapped.back, 0, 0);
    return place && tapped ? `${tapped.cfi.split("!")[0]}|${place.position}|${place.sentence}` : "";
  }, [tapped]);
  const analysis = analysisKey ? sentenceAnalysis.entries[analysisKey] : undefined;
  function analyzeSentence() {
    if (!tapped || !analysisKey || (analysis && !analysis.error)) return;
    void sentenceAnalysis.start(analysisKey, tapped.surface, (before, after) => tapped.passage(tapped.back, before, after));
  }
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [manualResult, setManualResult] = useState<Result>();
  const [manualError, setManualError] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const manualGeneration = useRef(0);
  async function searchDictionary() {
    const text = query.trim();
    if (!text) return;
    const current = ++manualGeneration.current;
    setManualBusy(true); setManualError(""); setManualResult(undefined);
    const creditLookup = prepareActivityLookup(book);
    try {
      const response = await invoke<LookupResponse & Result>("lookup_text", { text, offset: 0 });
      if (manualGeneration.current === current) {
        const result = readerLookupResult(response);
        setManualResult(result);
        if (result.entries.length) void creditLookup().catch(reason => setManualError(`Activity save failed: ${String(reason)}`));
      }
    } catch (reason) {
      if (manualGeneration.current === current) setManualError(String(reason));
    } finally {
      if (manualGeneration.current === current) setManualBusy(false);
    }
  }
  useEffect(() => () => { manualGeneration.current++; }, []);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersReady, setChaptersReady] = useState(false);
  const [chapterPending, setChapterPending] = useState(false);
  const [result, setResult] = useState<Result>();
  const [sentence, setSentence] = useState("");
  const [lookupCfi, setLookupCfi] = useState("");
  const [passageNote, setPassageNote] = useState("");
  const [savedRevision, setSavedRevision] = useState(0);
  const [saveMessage, setSaveMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(
    "Choose a local EPUB copy (up to 64 MB). It stays on this device.",
  );
  const [resumeRevision, setResumeRevision] = useState(0);
  useEffect(() => {
    if (!syncNotice) return;
    const timer = setTimeout(() => setSyncNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [syncNotice]);
  useEffect(() => {
    const back = () => {
      if (menu.current?.open && history.state?.tmwReaderMenu && !history.state.tmwReaderPanel) {
        setPanel(null);
        return;
      }
      setImage(undefined);
      dialog.current?.close();
      menu.current?.close();
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  useEffect(() => {
    const save = () => checkpoint.current();
    let paused = false;
    const lifecycle = (event: Event) => {
      const state = (event as CustomEvent).detail;
      if (state === "pause") { paused = true; readerForeground.current = false; save(); }
      else if (state === "resume" || (state === "foreground" && paused)) {
        readerForeground.current = true;
        paused = false;
        setResumeRevision(value => value + 1);
        window.dispatchEvent(new Event("resize"));
      }
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", save);
    window.addEventListener("tmw-lifecycle", lifecycle);
    return () => {
      save();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("tmw-lifecycle", lifecycle);
    };
  }, []);
  useEffect(() => {
    void localBook()
      .then(setBook)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (!book || !host.current) return;
    let disposed = false;
    const locationKey = `tmw-local-cfi-${book.id ?? "legacy"}`;
    const reopening = progressSession.current?.book === book;
    if (!reopening) setJumps([]);
    let initialCfi = (reopening && anchor.current) || localStorage.getItem(locationKey);
    // Keep held/failed navigation across foreground and presentation reopens.
    const progress: ProgressSession = progressSession.current?.book === book ? progressSession.current : {
      book, dirty: false, pendingCfi: "", syncedCfi: "", lastSubmitted: "",
      savingCfi: "", conflictCfi: "", opening: true, checking: false,
      writing: null, preparing: null,
    } satisfies ProgressSession;
    progressSession.current = progress;
    progress.opening = true;
    setPositionConflict(progress.conflictCfi);
    setSyncNotice("");
    const instance = createReaderBook(book.bytes);
    setChapters([]);
    setChaptersReady(false);
    setChapterPending(false);
    void instance.loaded?.navigation.then((navigation) => {
      if (!disposed) { setChapters(navigation.toc); setChaptersReady(true); }
    }).catch(() => { if (!disposed) setChaptersReady(true); });
    let opening = true;
    let displayedCfi: string | undefined;
    const conflict = (cfi: string) => {
      progress.conflictCfi = cfi;
      if (!disposed) setPositionConflict(cfi);
    };
    const flushProgress = () => {
      const cfi = progress.pendingCfi;
      if (!progress.dirty || !cfi || progress.opening || progress.checking ||
          progress.conflictCfi || progress.writing || repaginating.current) return;
      if (cfi === progress.lastSubmitted) {
        progress.dirty = false;
        progress.pendingCfi = "";
        return;
      }
      localStorage.setItem(locationKey, cfi);
      progress.lastSubmitted = cfi;
      if (!book.catalog) {
        progress.dirty = false;
        progress.pendingCfi = "";
        return;
      }
      progress.savingCfi = cfi;
      let succeeded = false;
      progress.writing = saveUserData(book.catalog, "progress", { locationCfi: cfi })
        .then(() => {
          succeeded = true;
          progress.syncedCfi = cfi;
          if (progress.pendingCfi === cfi) { progress.dirty = false; progress.pendingCfi = ""; }
        }).catch((e) => {
          progress.lastSubmitted = "";
          if (!disposed) setError(`Progress save failed: ${String(e)}`);
        }).finally(() => {
          progress.writing = null;
          progress.savingCfi = "";
          // Serialize/coalesce newer turns; a failed write waits for a checkpoint retry.
          if (succeeded) flushProgress();
        });
    };
    checkpoint.current = () => {
      if (opening || repaginating.current) return;
      const location = view.current?.currentLocation() as unknown as PageLocation;
      anchor.current = location?.start?.cfi ?? anchor.current;
      // Reflow can move the page start. Only a deliberate relocation supplies
      // pendingCfi; lifecycle/layout checkpoints must never invent a user write.
      flushProgress();
    };
    const prepare = async () => {
      await progress.preparing?.catch(() => {});
      await progress.writing;
      if (disposed) return undefined;
      const request = mobileUser<UserState>({ action: "userPrepareOpen", ...book.catalog });
      progress.preparing = request;
      try { return await request; }
      finally { if (progress.preparing === request) progress.preparing = null; }
    };
    const remoteCfi = (state?: UserState) => state?.progress && !state.progress.deleted &&
      state.progress.contentVersion === book.catalog?.version ? state.progress.fields.locationCfi : undefined;
    const isRemoteChange = (cfi: string) => cfi !== progress.syncedCfi &&
      cfi !== progress.pendingCfi && cfi !== progress.savingCfi;
    const follow = async (cfi: string) => {
      const rendition = view.current;
      if (!cfi || disposed || !rendition || repaginating.current || navigation.current) return;
      clearTimeout(resizeTimer);
      repaginating.current = true;
      generation.current++; activity.current?.invalidate();
      try {
        await rendition.display(cfi);
        if (disposed || view.current !== rendition) return;
        const location = rendition.currentLocation() as unknown as PageLocation;
        anchor.current = location?.start?.cfi ?? cfi;
        progress.syncedCfi = cfi;
        progress.lastSubmitted = anchor.current;
        progress.pendingCfi = "";
        progress.dirty = false;
        conflict("");
        setSyncNotice("Moved to synced reading position.");
      } catch {
        if (!disposed) conflict(cfi);
      } finally {
        if (!disposed) repaginating.current = false;
      }
    };
    const check = async () => {
      if (!book.catalog || disposed || opening || repaginating.current ||
          !readerForeground.current || document.visibilityState !== "visible" || progress.checking || progress.preparing) return;
      progress.checking = true;
      try {
        const cfi = remoteCfi(await prepare());
        if ((disposed && progress.opening) || repaginating.current || !cfi || !isRemoteChange(cfi)) return;
        if (progress.dirty || navigation.current || progress.conflictCfi) conflict(cfi);
        else if (!disposed) await follow(cfi);
      } catch {
        // Offline/timeout checks must not interrupt reading or flood the UI.
      } finally {
        progress.checking = false;
        // Closing during a check still flushes confirmed local navigation when
        // the result agrees (or the PC is offline). A reopen owns its own check.
        if (!progress.opening) flushProgress();
      }
    };
    checkPosition.current = () => { void check(); };
    keepPosition.current = () => {
      if (!progress.conflictCfi || repaginating.current || navigation.current) return;
      const location = view.current?.currentLocation() as unknown as PageLocation;
      progress.pendingCfi = location?.start?.cfi ?? anchor.current;
      progress.dirty = true;
      progress.syncedCfi = progress.conflictCfi;
      progress.lastSubmitted = ""; // Keeping the same CFI is an explicit new write.
      conflict("");
      flushProgress();
    };
    goToSynced.current = () => { void follow(progress.conflictCfi); };
    const visible = () => { if (document.visibilityState === "visible") void check(); };
    const foreground = (event: Event) => {
      if ((event as CustomEvent).detail === "foreground") void check();
    };
    const checkTimer = book.catalog ? setInterval(() => { void check(); }, 10000) : undefined;
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    window.addEventListener("tmw-lifecycle", foreground);
    instance.spine?.hooks.content.register((doc: Document) => {
      prepareReaderDocument(
        doc,
        fontSizeRef.current,
        instance.packaging?.metadata?.layout === "pre-paginated",
        writing, typography,
      );
      applyReaderFurigana(doc, hideFurigana, instance.packaging?.metadata?.layout === "pre-paginated");
      applyReaderColors(doc, themeRef.current, instance.packaging?.metadata?.layout === "pre-paginated");
    });
    anchor.current = initialCfi ?? "";
    let observer: ResizeObserver | undefined;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const resize = () => {
      if (opening) return;
      checkpoint.current();
      const cfi = anchor.current;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const rendition = view.current;
        const box = host.current?.getBoundingClientRect();
        if (disposed || !rendition || !box?.width || !box.height) return;
        repaginating.current = true;
        generation.current++; activity.current?.invalidate();
        rendition.resize(Math.round(box.width), Math.round(box.height));
        void rendition
          .display(cfi || undefined)
          .catch((e) => {
            if (!disposed) setError(`Reader resize failed: ${String(e)}`);
          })
          .finally(() => {
            repaginating.current = false;
          });
      }, 160);
    };
    window.addEventListener("resize", resize);
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(resize);
      observer.observe(host.current);
    }
    async function start() {
      setError("");
      if (book?.catalog) {
        try {
          setStatus("Checking PC reading position…");
          let state: UserState | undefined;
          try {
            state = await prepare();
          } catch (reason) {
            if (disposed) return;
            setError(`Could not check the PC reading position. Opening the saved position. ${String(reason)}`);
            state = await readUserState(book.catalog);
          }
          if (disposed) return;
          const cfi = remoteCfi(state);
          if (progress.dirty || progress.conflictCfi) {
            if (cfi && isRemoteChange(cfi)) conflict(cfi);
            initialCfi = progress.pendingCfi || anchor.current || initialCfi;
          } else if (cfi) {
            initialCfi = cfi;
            progress.syncedCfi = cfi;
          }
        } catch (e) {
          if (!disposed) setError(`Local progress could not be loaded: ${String(e)}`);
        }
      }
      await instance.opened;
      if (disposed || !host.current) return;
      const isFixed = instance.packaging?.metadata?.layout === "pre-paginated";
      setFixed(isFixed);
      host.current.parentElement!.style.padding = isFixed ? "0" : { narrow: "0", normal: "6px", wide: "18px" }[typography.margin];
      const rendition = instance.renderTo(host.current, { ...readerRenditionOptions(), ...(instance.packaging?.metadata?.layout !== "pre-paginated" ? { flow: "paginated", defaultDirection: "ltr", spread: "none" } : {}) });
      view.current = rendition;
      await rendition.started;
      if (disposed) return;
      if (instance.packaging?.metadata?.layout !== "pre-paginated") rendition.direction("ltr");
      if (instance.packaging?.metadata?.layout !== "pre-paginated")
        rendition.themes?.fontSize(`${fontSizeRef.current}px`);
      rendition.hooks.content.register(
        (contents: { document: Document; cfiFromRange: (range: Range) => string }) => {
          const doc = contents.document;
          applyReaderFurigana(doc, hideFurigana, instance.packaging?.metadata?.layout === "pre-paginated");
          let down: { x: number; y: number; time: number; id: number } | undefined;
          let moved = false;
          doc.addEventListener("pointerdown", (e) => {
            if (!e.isPrimary) {
              down = undefined;
              return;
            }
            down = { x: e.clientX, y: e.clientY, time: performance.now(), id: e.pointerId };
            moved = false;
          });
          doc.addEventListener("pointermove", (e) => {
            if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) moved = true;
          });
          doc.addEventListener(
            "scroll",
            () => {
              moved = true;
            },
            true,
          );
          doc.addEventListener("pointercancel", () => {
            down = undefined;
          });
          doc.addEventListener("pointerup", (e) => {
            const begin = down;
            down = undefined;
            if (
              !isLookupTap(
                begin,
                { x: e.clientX, y: e.clientY, time: performance.now(), id: e.pointerId },
                moved,
              )
            )
              return;
            if (disposed || (e.target as Node | null)?.nodeType !== 1) return;
            if ((e.target as Element).closest("a,button,input,textarea,select,rt,rp")) return;
            const src = illustrationSource(e.target as Element);
            if (src) {
              generation.current++;
              history.pushState({ ...history.state, tmwIllustration: true }, "");
              setImage(src);
              return;
            }
            const caret = caretAt(doc, e.clientX, e.clientY);
            if (!caret) {
              // Chapter iframes can span many columns and be translated by epub.js.
              // Convert their local pointer coordinates to the visible reader pane.
              const pane = host.current?.getBoundingClientRect();
              const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
              if (pane && begin) {
                const vertical = writing === "vertical-rl" && instance.packaging?.metadata?.layout !== "pre-paginated";
                const offset = (frame?.left ?? pane.left) - pane.left;
                const direction = edgePageTurn(begin.x + offset, e.clientX + offset, pane.width);
                if (direction) edgeTurn(vertical ? (direction === "next" ? "previous" : "next") : direction);
              }
              return;
            }
            const node = caret.node;
            const root =
              node.parentElement?.closest("p,li,h1,h2,h3,blockquote,td") ?? node.parentElement;
            if (!root) return;
            const target = dictionaryTextAt(root, node, caret.offset);
            if (!target) return;
            // Bound tokenization around the tapped code point without changing its offset.
            const chars = [...target.text];
            const start = Math.max(0, target.offset - 4000);
            const text = chars.slice(start, start + 8000).join("");
            const offset = target.offset - start;
            const current = ++generation.current;
            const creditLookup = prepareActivityLookup(book);
            const context = sentenceAt(text, offset);
            setSentence(context);
            let cfi = "";
            try {
              const range = doc.createRange();
              range.setStart(node, caret.offset);
              range.collapse(true);
              cfi = contents.cfiFromRange(range);
            } catch {
              /* A text excerpt can be retained without a jump anchor. */
            }
            setLookupCfi(cfi);
            setTapped(undefined);
            setPassageNote("");
            setSaveMessage("");
            setResult(undefined);
            setError("");
            if (!dialog.current?.open) {
              history.pushState({ tmwLookup: true }, "");
              dialog.current?.showModal();
            }
            void invoke<LookupResponse & Result>("lookup_text", { text, offset })
              .then((response) => {
                const r = readerLookupResult(response);
                if (generation.current === current && !disposed) {
                  setResult(r);
                  setTapped({
                    surface: r.target.surface, cfi, back: Math.max(0, offset - (r.matchedSpan?.start ?? offset)),
                    passage: (back, before, after) => passageAt(doc.body ?? doc.documentElement, node, caret.offset, back, before, after),
                  });
                  if (r.entries.length > 0) void creditLookup().catch(e => { if (!disposed) setSaveMessage(`Activity save failed: ${String(e)}`); });
                  // Display definitions first; persistence runs on the native local executor.
                  if (r.entries.length > 0) void recordLookup(book!, r, context, cfi).catch((e) => {
                    if (!disposed) setSaveMessage(`History save failed: ${String(e)}`);
                  });
                }
              })
              .catch((e) => {
                if (generation.current === current && !disposed) setError(String(e));
              });
          });
          applyReaderColors(doc, themeRef.current, instance.packaging?.metadata?.layout === "pre-paginated");
        },
      );
      rendition.on("relocated", (location: { start: { cfi: string } }) => {
        if (disposed) return;
        anchor.current = location.start.cfi;
        if (opening) displayedCfi = location.start.cfi;
        else if (!repaginating.current && navigation.current?.rendition === rendition) {
          progress.dirty = true;
          progress.pendingCfi = location.start.cfi;
        }
      });
      try {
        await rendition.display(initialCfi ?? undefined);
      } catch {
        await rendition.display();
      }
      if (!disposed) {
        // Opening/reflow can round a CFI to the page start. Merely displaying a
        // cached position must never become a new last-write-wins phone update.
        const location = rendition.currentLocation() as unknown as PageLocation;
        anchor.current = location?.start?.cfi ?? displayedCfi ?? initialCfi ?? "";
        if (!progress.dirty) progress.lastSubmitted = anchor.current;
        opening = false;
        progress.opening = false;
        flushProgress();
        activity.current = trackAndroidReading(rendition, book!, instance.packaging?.metadata?.layout === "pre-paginated", message => { if (!disposed) setError(message); });
        setStatus(book!.name);
        if (book?.catalog) void invoke("mobile_storage", { args: { action: "markOpened", ns: book.catalog.ns, id: book.catalog.id } })
          .then(() => window.dispatchEvent(new Event("tmw-reader-opened")))
          .catch(reason => { if (!disposed) setError(`Could not update recent reading: ${String(reason)}`); });
      }
    }
    void start().catch((e) => {
      if (!disposed) setError(`Could not open EPUB: ${String(e)}`);
    });
    return () => {
      activity.current?.stop(); activity.current = null;
      checkpoint.current();
      checkpoint.current = () => {};
      checkPosition.current = () => {};
      keepPosition.current = () => {};
      goToSynced.current = () => {};
      disposed = true;
      navigation.current = null;
      repaginating.current = false;
      invalidateLookup();
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      clearTimeout(resizeTimer);
      clearInterval(checkTimer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
      window.removeEventListener("tmw-lifecycle", foreground);
      view.current?.destroy();
      view.current = null;
      instance.destroy();
    };
  }, [book, writing, hideFurigana, typography, resumeRevision]);
  function changeFont(size: number) {
    activity.current?.invalidate();
    checkpoint.current();
    const cfi = anchor.current;
    localStorage.setItem(FONT_SIZE_KEY, String(size));
    setFontSize(size);
    fontSizeRef.current = size;
    const rendition = view.current;
    if (!rendition || rendition.book?.packaging?.metadata?.layout === "pre-paginated") return;
    generation.current++;
    dialog.current?.close();
    repaginating.current = true;
    rendition.themes?.fontSize(`${size}px`);
    void rendition
      .display(cfi || undefined)
      .catch((e) => setError(String(e)))
      .finally(() => {
        repaginating.current = false;
      });
  }
  async function select(file?: File) {
    if (!file) return;
    try {
      if (!file.name.toLowerCase().endsWith(".epub") || file.size > 64_000_000)
        throw new Error("Select an EPUB smaller than 64 MB.");
      setStatus("Saving local copy…");
      const selected = { name: file.name, bytes: await file.arrayBuffer() };
      const digest = await crypto.subtle.digest("SHA-256", selected.bytes);
      const identified = {
        ...selected,
        id: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
          "",
        ),
      };
      await localBook(identified);
      setBook(identified);
      onLocalSelection?.();
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }
  async function turn(direction: "next" | "previous") {
    const rendition = view.current;
    if (!rendition || repaginating.current || chapterPending || navigation.current) return;
    const current = ++generation.current;
    const credit = direction === "next" ? activity.current?.prepare() : undefined;
    dialog.current?.close();
    const turned = direction === "next"
      ? quizOffer.turning(book?.catalog ? readChapters(rendition) : null, rendition, () => view.current === rendition) : undefined;
    try {
      await navigate(rendition, () => turnReaderPage(rendition, direction, {
        // epub.js's public declaration describes one endpoint, while the runtime returns start/end.
        location: () => rendition.currentLocation() as unknown as PageLocation,
        nextSection: async (index) => {
          const next = rendition.book.spine.get(index)?.next();
          if (next?.href && view.current === rendition) await rendition.display(next.href);
        },
      }));
      if (generation.current === current && view.current === rendition && !repaginating.current) { credit?.(); turned?.(); }
    } catch (e) {
      setError(String(e));
    }
  }
  async function navigate(rendition: Rendition, operation: () => Promise<unknown>) {
    if (navigation.current || repaginating.current || progressSession.current?.opening) return;
    // No per-turn PC check: holding a save behind a network round trip would
    // risk losing it offline. Periodic/foreground checks detect PC changes.
    const ticket = { rendition };
    const progress = progressSession.current;
    const previous = progress && { dirty: progress.dirty, pendingCfi: progress.pendingCfi };
    navigation.current = ticket;
    try {
      await operation();
      // epub.js reports relocation on an animation frame after display resolves.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    } catch (reason) {
      if (progress && previous && navigation.current === ticket) Object.assign(progress, previous);
      throw reason;
    } finally {
      if (navigation.current === ticket) {
        navigation.current = null;
        if (view.current === rendition) checkpoint.current();
      }
    }
  }
  function jump(cfi: string, back = false) {
    const rendition = view.current;
    if (!rendition || chapterPending || navigation.current || repaginating.current || progressSession.current?.opening) return;
    checkpoint.current();
    const from = anchor.current;
    activity.current?.invalidate();
    generation.current++;
    dialog.current?.close();
    setChapterPending(true);
    void navigate(rendition, () => rendition.display(cfi)).then(() => {
      if (view.current !== rendition) return;
      if (back) setJumps(stack => stack.slice(0, -1));
      else if (from && from !== anchor.current) setJumps(stack => [...stack.slice(-19), from]);
      menu.current?.close();
    }).catch(e => {
      if (view.current === rendition) setError("Could not jump: " + String(e));
    }).finally(() => { if (view.current === rendition) setChapterPending(false); });
  }
  async function savePassage(bookmark = false) {
    if (!book?.catalog || saving) return;
    setSaving(true);
    setSaveMessage("");
    try {
      const location = view.current?.currentLocation() as unknown as PageLocation;
      await saveUserData(book.catalog, "passage", {
        surface: bookmark ? "Bookmark" : (result?.target.surface ?? "Excerpt"),
        headword: bookmark ? null : (result?.target.lemma ?? null),
        reading: bookmark ? null : (result?.target.reading ?? null),
        sentence: bookmark ? "" : sentence,
        note: bookmark ? "" : passageNote,
        locationCfi: bookmark ? (location?.start?.cfi ?? "") : lookupCfi,
      });
      setSavedRevision((v) => v + 1);
      setSaveMessage("Saved on this device; sync queued.");
    } catch (e) {
      setSaveMessage(`Save failed: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="reader-screen" style={{ background: readerThemes[theme].background, color: readerThemes[theme].foreground,
      "--reader-background": readerThemes[theme].background, "--reader-foreground": readerThemes[theme].foreground } as CSSProperties}>
      <div style={{ height: "calc(100% - 52px)" }}>
        <div ref={host} className="reader-host" aria-label="Book pages" />
      </div>
      {(positionConflict || syncNotice) && <div className="reader-sync" role="status"
        style={{ background: readerThemes[theme].background, color: readerThemes[theme].foreground }}>
        {positionConflict ? <>
          <p>Reading position updated on another device.</p>
          <div className="flex flex-wrap gap-2">
            <button className="control" onClick={() => goToSynced.current()}>Go to synced position</button>
            <button className="control" onClick={() => keepPosition.current()}>Keep this position</button>
          </div>
        </> : syncNotice}
      </div>}
      {quizOffer.offer && !positionConflict && <QuizOffer chapter={quizOffer.offer} onDismiss={quizOffer.dismiss} onAccept={() => {
        const chapter = quizOffer.offer!;
        openMenu();
        openQuiz();
        void quiz.start(chapter, quizQuestions());
      }} />}
      {image && <Illustration src={image} dismiss={() => {
        setImage(undefined);
        if (history.state?.tmwIllustration) history.back();
      }} />}
      <nav style={{ background: readerThemes[theme].background, color: readerThemes[theme].foreground,
        gridTemplateColumns: hideFurigana && !fixed ? "1fr 1fr 1fr 1fr" : undefined }} className="reader-page-bar" aria-label="Page navigation">
        <button aria-label={writing === "vertical-rl" ? "Next page" : "Previous page"} disabled={!book} onClick={() => void turn(writing === "vertical-rl" ? "next" : "previous")}>
          {writing === "vertical-rl" ? "← Next" : "← Previous"}
        </button>
        {hideFurigana && !fixed && <PeekButton {...peek} />}
        <button
          className="reader-menu-handle"
          aria-label="Open reader menu"
          onClick={openMenu}
          onPointerDown={(e) => {
            swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerUp={(e) => {
            const begin = swipe.current;
            swipe.current = undefined;
            if (
              begin?.id === e.pointerId &&
              begin.y - e.clientY > 40 &&
              Math.abs(begin.x - e.clientX) < 60
            )
              openMenu();
          }}
          onPointerCancel={() => {
            swipe.current = undefined;
          }}
        >
          <span aria-hidden="true">☰</span>
          {book ? "Menu" : "Open a book"}
        </button>
        <button aria-label={writing === "vertical-rl" ? "Previous page" : "Next page"} disabled={!book} onClick={() => void turn(writing === "vertical-rl" ? "previous" : "next")}>
          {writing === "vertical-rl" ? "Previous →" : "Next →"}
        </button>
      </nav>
      {error && (
        <p className="reader-error" role="alert">
          {error}
        </p>
      )}
      <dialog
        ref={menu}
        className="reader-menu lookup"
        aria-labelledby={panel ? undefined : "reader-menu-title"}
        aria-label={panel ? "Reader menu" : undefined}
        onCancel={(e) => {
          e.preventDefault();
          history.back();
        }}
        onClose={() => {
          if (history.state?.tmwReaderPanel) history.go(-2);
          else if (history.state?.tmwReaderMenu) history.back();
        }}
      >
        <div className="reader-menu-heading">
          {panel ? <button className="control" onClick={() => history.back()}>← Menu</button> : <h2 id="reader-menu-title">Reading controls</h2>}
          <button className="control" onClick={() => menu.current?.close()}>
            Close menu
          </button>
        </div>
        {error && (
          <p role="alert" className="text-red-300">
            {error}
          </p>
        )}
        {!panel && <>
          <button
            className="control primary"
            onClick={() => {
              checkpoint.current();
              onExit?.();
            }}
          >
            Exit reader
          </button>
          <ChapterPicker chapters={chapters} ready={chaptersReady} pending={chapterPending} onJump={jump} />
          <div className="reader-menu-items">
            {!!jumps.length && <button className="control" disabled={chapterPending}
              onClick={() => jump(jumps[jumps.length - 1], true)}>↩ Jump back</button>}
            {book?.catalog && !fixed && <>
              <button className="control" onClick={() => openPanel("recap")}>✦ Story so far</button>
              <button className="control" onClick={openQuiz}>✦ Chapter quiz</button>
            </>}
            <button className="control" onClick={() => openPanel("look")}>Aa Text and theme</button>
            {book?.catalog && <>
              <button className="control" disabled={saving} onClick={() => void savePassage(true)}>Bookmark this page</button>
              <button className="control" onClick={() => openPanel("passages")}>Saved passages</button>
            </>}
            <button className="control" onClick={() => openPanel("history")}>Lookup history</button>
            <button className="control" onClick={() => openPanel("dictionary")}>Dictionary</button>
          </div>
          <p aria-live="polite">{saveMessage}</p>
          <p aria-live="polite" className="text-sm">
            {status}
          </p>
          <label className="reader-import block">
            Open EPUB
            <input
              aria-label="Open local EPUB"
              type="file"
              accept=".epub,application/epub+zip"
              onChange={(e) => {
                void select(e.target.files?.[0]);
                e.target.value = "";
              }}
              className="block w-full py-3"
            />
          </label>
          {book && !book.catalog && (
            <p className="text-sm">
              This manually opened copy keeps its position locally. Open a catalog download to sync
              progress and notes.
            </p>
          )}
        </>}
        {panel === "recap" && <StorySoFar state={storySoFar.state} onStart={() => void storySoFar.start(pageStart(view.current), null)} onCancel={storySoFar.cancel} />}
        {panel === "quiz" && <ChapterQuiz quiz={quiz} scopes={quizScopes} questions={quizQuestions()} />}
        {panel === "look" && <section aria-label="Text and theme" className="reader-toolbar">
          <h2 className="basis-full text-lg font-semibold">Text and theme</h2>
          <div className="reader-font-controls" role="group" aria-label="Text size">
            <button
              className="control"
              aria-label="Smaller text"
              disabled={fontSize <= 16}
              onClick={() => changeFont(Math.max(16, fontSize - 2))}
            >
              A−
            </button>
            <output aria-live="polite">{fontSize} px</output>
            <button
              className="control"
              aria-label="Larger text"
              disabled={fontSize >= 32}
              onClick={() => changeFont(Math.min(32, fontSize + 2))}
            >
              A+
            </button>
          </div>
          {!fixed && <TypographyControls value={typography} change={value => { checkpoint.current(); setTypography(value); }} />}
          <label><input type="checkbox" checked={hideFurigana} onChange={(event) => { checkpoint.current(); localStorage.setItem(READER_FURIGANA_KEY, String(event.target.checked)); setHideFurigana(event.target.checked); }} /> Hide furigana</label>
          <label>Writing direction <select aria-label="Writing direction" value={writing} onChange={(event) => { checkpoint.current(); localStorage.setItem(READER_WRITING_KEY, event.target.value); setWriting(readerWriting(event.target.value)); }}><option value="horizontal-tb">Horizontal left to right</option><option value="vertical-rl">Vertical right to left</option></select></label>
          <label>Reading theme
            <select aria-label="Reading theme" value={theme} onChange={(event) => setTheme(readerTheme(event.target.value, "paper"))}>
              {Object.entries(readerThemes).map(([value, palette]) => <option key={value} value={value}>{palette.label}</option>)}
            </select>
          </label>
        </section>}
        {panel === "passages" && book?.catalog && (
          <SavedPassages
            key={`${book.catalog.ns}:${book.catalog.id}:${book.catalog.version}`}
            book={book.catalog}
            revision={savedRevision}
            onJump={(cfi) => {
              jump(cfi);
            }}
          />
        )}
        {panel === "history" && (
          <LookupHistory
            book={book}
            onJump={(cfi) => {
              jump(cfi);
            }}
          />
        )}
        {panel === "dictionary" && <section aria-label="Reader dictionary">
          <h2 className="text-lg font-semibold">Dictionary</h2>
          <p>Tap a word in the book for definitions. Search here to check your offline dictionaries.</p>
          <form onSubmit={(event) => { event.preventDefault(); void searchDictionary(); }}>
            <label>Japanese word<input aria-label="Japanese word" value={query} onChange={(event) => { manualGeneration.current++; setManualBusy(false); setManualResult(undefined); setQuery(event.target.value); }} /></label>
            <button className="control" disabled={manualBusy || !query.trim()}>{manualBusy ? "Looking up…" : "Look up"}</button>
          </form>
          {manualError && <p role="alert">{manualError}</p>}
          {manualResult?.entries.length === 0 && <p>No local definition found.</p>}
          {manualResult?.groups ? manualResult.groups.map((group, i) => <article key={i}><h3>{group.term} {group.reading}</h3>{group.matches.map(({ entry }, index) => <section key={index}><h4>{entry.provenance.title}</h4><DictionaryGlossary entry={entry} /></section>)}</article>) : manualResult?.entries.map((entry, i) => <article key={i}><h3>{entry.term} {entry.reading}</h3><p>{entry.definitions.join("; ")}</p></article>)}
          <DictionaryManager />
        </section>}
      </dialog>
      <dialog
        onPointerDown={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          backdropPress.current = event.target === event.currentTarget &&
            (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom);
        }}
        onPointerCancel={() => { backdropPress.current = false; }}
        onClick={event => {
          // Android retargets the opening word tap's click to the new modal backdrop.
          // Only a gesture that began on this backdrop may dismiss it.
          const beganOutside = backdropPress.current;
          backdropPress.current = false;
          if (!beganOutside || event.target !== event.currentTarget) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.current?.close();
        }}
        ref={dialog}
        aria-labelledby="lookup-title"
        onCancel={(event) => {
          event.preventDefault();
          history.back();
        }}
        onClose={() => {
          backdropPress.current = false;
          generation.current++;
          if (history.state?.tmwLookup) history.back();
        }}
        className="lookup"
      >
        <button className="control float-right" onClick={() => dialog.current?.close()}>
          Close
        </button>
        <h2 id="lookup-title" className="text-xl">
          {result?.target.surface ?? "Looking up…"}
        </h2>
        <p lang="ja" className="my-3 text-sm">
          {sentence}
        </p>
        {error && <p role="alert">{error}</p>}
        {book?.catalog && analysisKey && !analysis && <button className="control" onClick={analyzeSentence}>✦ Analyze with AI</button>}
        {analysis && <SentenceAnalysis key={analysisKey} analysis={analysis} onAsk={question => void sentenceAnalysis.ask(analysisKey, analysis, question)} onCancel={sentenceAnalysis.cancel} onRetry={analyzeSentence} />}
        {result && (
          <>
            {book?.catalog && (
              <div className="my-3">
                <label>
                  Note
                  <textarea
                    className="block w-full bg-slate-800 p-2"
                    maxLength={2000}
                    value={passageNote}
                    onChange={(e) => setPassageNote(e.target.value)}
                  />
                </label>
                <button className="control" disabled={saving} onClick={() => void savePassage()}>
                  Save excerpt
                </button>
                <p aria-live="polite">{saveMessage}</p>
              </div>
            )}
            <p className="text-sm" lang="ja">
              {result.target.lemma} · {result.target.reading}
            </p>
            {result.entries.length === 0 && <p>No local definition found.</p>}
            {result.groups ? result.groups.map((group, i) => <article key={i} className="border-t border-slate-600 py-3">
              <h3>{group.term} {group.reading}</h3>
              {group.matches.map(({ entry }, index) => <section key={index}>
                <h4>{entry.provenance.title}</h4><DictionaryGlossary entry={entry} />
              </section>)}
            </article>) : result.entries.map((e, i) => (
              <article key={i} className="border-t border-slate-600 py-3">
                <h3>
                  {e.term} {e.reading}
                </h3>
                <p>{e.definitions.join("; ")}</p>
              </article>
            ))}
          </>
        )}
      </dialog>
    </section>
  );
}
