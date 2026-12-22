import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Everything that decides what the library window shows, except the reader. */
export type View = {
  active: string;
  readingStatus?: string;
  rootId?: number;
  tagId?: number;
  collectionId?: number;
  genreId?: number;
  bookFormat?: "manga" | "book";
  author?: string;
  needsMetadata: boolean;
  hideDuplicateTitles: boolean;
  query: string;
  sort: string;
  series: { key: string; title: string } | null;
  bookId: number | null;
  report: { tab: string; domain?: string; reportId?: number } | null;
};
type Entry<Saved> = { view: View; saved?: Saved };
export type HistoryControls = { back: () => void; forward: () => void; canBack: boolean; canForward: boolean; language: "ja" | "en" };

export const HistoryContext = createContext<HistoryControls | null>(null);

const LIMIT = 50;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Sorting, typing on in a search and moving inside a report are not steps of their own. */
const outline = (view: View) => ({ ...view, sort: "", query: !!view.query, report: !!view.report });
const layers = (view: View) => Number(!!view.series) + Number(!!view.bookId) + Number(!!view.report);

/**
 * Records every view the user reaches, so Back and Forward can return to it. `capture`
 * returns what to keep of the view being left, such as its loaded list.
 */
export function useViewHistory<Saved>({ view, language, capture, apply, canLeave }: {
  view: View;
  language: "ja" | "en";
  capture: () => Saved;
  apply: (view: View, saved?: Saved) => void;
  canLeave: (next: View) => boolean;
}): HistoryControls {
  const entries = useRef<Entry<Saved>[]>([{ view }]);
  const index = useRef(0);
  const [position, setPosition] = useState({ index: 0, length: 1 });
  const latest = useRef({ capture, apply, canLeave });
  const key = JSON.stringify(view);
  useEffect(() => {
    const next = JSON.parse(key) as View;
    const current = entries.current[index.current];
    if (same(current.view, next)) return;
    current.saved = latest.current.capture();
    const previous = entries.current[index.current - 1];
    if (same(outline(current.view), outline(next))) {
      current.view = next;
    } else if (previous && same(previous.view, next) && layers(next) < layers(current.view)) {
      // Closing a book, report or series is the same as going back.
      index.current--;
    } else {
      entries.current = [...entries.current.slice(0, index.current + 1), { view: next }].slice(-LIMIT);
      index.current = entries.current.length - 1;
    }
    setPosition({ index: index.current, length: entries.current.length });
  }, [key]);
  // After the recording effect, which needs what was on screen before this change.
  useEffect(() => { latest.current = { capture, apply, canLeave }; });
  const go = useCallback((step: number) => {
    const target = entries.current[index.current + step];
    if (!target || !latest.current.canLeave(target.view)) return;
    entries.current[index.current].saved = latest.current.capture();
    index.current += step;
    setPosition({ index: index.current, length: entries.current.length });
    latest.current.apply(target.view, target.saved);
  }, []);
  useEffect(() => {
    const move = (event: Event, step: number) => {
      // The reader covers the window and has its own navigation.
      if (event.defaultPrevented || document.querySelector(".desktop-reader")) return;
      event.preventDefault();
      go(step);
    };
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
      if (event.key === "ArrowLeft") move(event, -1);
      if (event.key === "ArrowRight") move(event, 1);
    };
    // The side buttons of a mouse.
    const onMouse = (event: MouseEvent) => {
      if (event.button === 3) move(event, -1);
      if (event.button === 4) move(event, 1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [go]);
  return useMemo(() => ({
    back: () => go(-1),
    forward: () => go(1),
    canBack: position.index > 0,
    canForward: position.index < position.length - 1,
    language,
  }), [go, position, language]);
}
