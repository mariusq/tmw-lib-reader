import { useRef, useState } from "react";
import { enoughText, type Chapters, type ChapterView, type ReadChapter } from "./chapterText";

type Shown = { atEnd?: boolean; start?: { cfi?: string } } | undefined;

/** Offers a quiz when a page turn finishes a chapter, once per chapter while the book is open.
 * It only suggests: nothing is sent before the reader accepts. */
export function useQuizOffer(wanted: () => boolean | Promise<boolean>) {
  const [offer, setOffer] = useState<ReadChapter | null>(null);
  const offered = useRef(new Set<number>());

  async function suggest(chapter: ReadChapter | null, current: () => boolean) {
    if (!chapter || offered.current.has(chapter.index)) return;
    offered.current.add(chapter.index);
    try {
      if (await wanted() && enoughText(await chapter.load()) && current()) setOffer(chapter);
    } catch { /* The quiz button still works. */ }
  }

  /** Call before turning to the next page, and the returned function after it. */
  function turning(chapters: Chapters | null, view: ChapterView, current: () => boolean) {
    setOffer(null);
    const chapter = chapters?.at(view) ?? -1;
    const from = (view.currentLocation() as Shown)?.start?.cfi;
    return () => {
      if (!chapters || chapter < 0 || !current()) return;
      const shown = view.currentLocation() as Shown;
      const ended = !!shown?.atEnd && shown.start?.cfi === from;
      if (ended || chapters.at(view) > chapter) void suggest(chapters.whole(chapter), current);
    };
  }

  return { offer, dismiss: () => setOffer(null), turning };
}
