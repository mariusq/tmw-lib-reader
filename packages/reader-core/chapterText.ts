import type { Chapter } from "./ChapterPicker";
import { textBefore } from "./passageContext";

/** Shorter chapters are title pages and contents. The PC refuses them too (`ai_quiz.rs`). */
const MIN_CHARACTERS = 300;

type Section = { index: number; url: string; href: string; linear?: boolean };
/** The parts of an epub.js book that are needed here. */
export type ChapterBook = { spine: { get: (target: string | number) => unknown }; load: (url: string) => Promise<unknown> };
type Page = { index?: number; cfi?: string };
export type ChapterView = { currentLocation: () => unknown; getRange?: (cfi: string) => Range | undefined };

/** Where a chapter of the table of contents starts. */
type Start = { spine: number; id: string | null; label: string };
/** Text the reader has read. Loading it reads the local book only. */
export type ReadChapter = {
  /** Identifies the (first) chapter while the book is open. */
  index: number;
  label: string;
  /** False when it ends with the current page instead of the chapter. */
  complete: boolean;
  load: () => Promise<string>;
};

/** The choices of the quiz button. A quiz that is offered always covers one finished chapter. */
export type QuizScopes = {
  current: ReadChapter | null;
  previous: ReadChapter | null;
  /** The chapters up to and including this one, for `upToHere`. */
  chapters: { index: number; label: string }[];
  upToHere: (from: number) => ReadChapter | null;
};
/** Where reading stops; without a point the current chapter is finished. */
type Here = { stop?: { spine: number; point: Range } };

export const enoughText = (text: string) => [...text.replace(/\s/g, "")].length >= MIN_CHARACTERS;

const bodyOf = (doc: Document) => doc.body ?? doc.querySelector("body") ?? doc.documentElement;
/** Everything in a chapter file, or what comes before an element in it. */
function until(doc: Document, end: Element | null) {
  const range = doc.createRange();
  if (end) range.setStartBefore(end);
  else { range.selectNodeContents(bodyOf(doc)); range.collapse(false); }
  return range;
}
/** Page numbers cannot tell this: epub.js counts them wrongly in vertical text. */
function endsFile(doc: Document, point: Range) {
  const rest = doc.createRange();
  rest.selectNodeContents(bodyOf(doc));
  rest.setStart(point.startContainer, point.startOffset);
  const left = rest.cloneContents();
  left.querySelectorAll("rt,rp,script,style").forEach(element => element.remove());
  return !left.textContent?.trim();
}
const anchor = (doc: Document, start: Start | undefined) => (start?.id ? doc.getElementById(start.id) : null);

/** A chapter can span several files, and one file can hold several chapters, so the table of
 * contents decides. A book without one is split by its files. */
export class Chapters {
  private readonly sections: Section[] = [];
  private readonly starts: Start[] = [];

  constructor(private readonly book: ChapterBook, contents: Chapter[]) {
    for (let index = 0, section; (section = book.spine.get(index) as Section | null); index++) this.sections.push(section);
    const add = (items: Chapter[]) => {
      for (const item of items) {
        const [path, id] = (item.href ?? "").trim().split("#");
        const section = path ? this.find(path) : null;
        if (section) this.starts.push({ spine: section.index, id: id ? decodeURIComponent(id) : null, label: item.label.trim() });
        add(item.subitems ?? []);
      }
    };
    try { add(contents); } catch { /* A damaged link leaves the chapters found so far. */ }
    if (!this.starts.length) this.starts = this.sections.map(section => ({ spine: section.index, id: null, label: "" }));
    this.starts.sort((a, b) => a.spine - b.spine);
    // A part and its first chapter often start at the same place.
    this.starts = this.starts.filter((start, at) => start.spine !== this.starts[at + 1]?.spine || start.id !== this.starts[at + 1].id);
  }

  private find(path: string): Section | null {
    const exact = this.book.spine.get(path) as Section | null;
    if (exact) return exact;
    // Links can be relative to a contents file in another folder.
    const name = path.split("/").pop();
    const same = this.sections.filter(section => section.href?.split("/").pop() === name);
    return same.length === 1 ? same[0] : null;
  }

  /** The chapter a page starts in, or -1 when it is unknown. */
  at(view: ChapterView): number {
    try {
      const start = (view.currentLocation() as { start?: Page } | undefined)?.start;
      const range = start?.cfi ? view.getRange?.(start.cfi) : null;
      if (!range || !Number.isInteger(start!.index)) return -1;
      const node = range.startContainer;
      const doc = node.ownerDocument ?? (node as Document);
      let found = -1;
      this.starts.forEach((item, at) => {
        if (item.spine > start!.index!) return;
        const element = item.spine === start!.index ? anchor(doc, item) : null;
        // An anchor further down belongs to a chapter that has not begun.
        if (!element || element === node || element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) found = at;
      });
      return found;
    } catch { return -1; }
  }

  whole(index: number): ReadChapter | null {
    const start = this.starts[index];
    return start ? { index, label: start.label, complete: true, load: () => this.text(index, index) } : null;
  }

  /** What can be asked about on this page. None of it goes past the page. */
  async read(view: ChapterView): Promise<QuizScopes | null> {
    const index = this.at(view);
    if (index < 0) return null;
    const here = await this.here(view, index);
    return {
      current: here && this.span(index, index, here),
      previous: this.whole(index - 1),
      chapters: this.starts.slice(0, index + 1).map((start, at) => ({ index: at, label: start.label })),
      upToHere: from => here && this.starts[from] && from <= index ? this.span(from, index, here) : null,
    };
  }

  private span(from: number, through: number, { stop }: Here): ReadChapter {
    const [first, last] = [this.starts[from].label, this.starts[through].label];
    return {
      index: from, label: from === through || !first || !last ? last : `${first} – ${last}`, complete: !stop,
      load: () => this.text(from, through, stop),
    };
  }

  private async here(view: ChapterView, index: number): Promise<Here | null> {
    try {
      const end = (view.currentLocation() as { end?: Page }).end;
      const point = end?.cfi ? view.getRange?.(end.cfi) : null;
      if (!point || !Number.isInteger(end!.index)) return null;
      const next = this.starts[index + 1];
      const doc = point.startContainer.ownerDocument ?? (point.startContainer as Document);
      const nextHere = next?.spine === end!.index ? anchor(doc, next) : null;
      const lastPage = endsFile(doc, point);
      const reached = nextHere ? point.comparePoint(nextHere, 0) <= 0 : false;
      // Taken before anything is loaded, because the page can be turned meanwhile.
      const stop = point.cloneRange();
      const complete = reached || (lastPage && !nextHere && !this.sections.some(section =>
        section.index > end!.index! && section.linear !== false && section.index < (next?.spine ?? Infinity))
        && !(next && next.spine > end!.index! && await this.goesOnBefore(next)));
      if (complete) return {};
      return { stop: { spine: end!.index!, point: stop } };
    } catch { return null; }
  }

  /** True when the file in which a chapter starts still has text of the one before it. */
  private async goesOnBefore(next: Start): Promise<boolean> {
    if (!next.id) return false;
    const doc = await this.book.load(this.sections[next.spine].url) as Document;
    const element = anchor(doc, next);
    return !!element && textBefore(until(doc, element)) !== "";
  }

  private async text(from: number, through: number, stop?: Here["stop"]): Promise<string> {
    const start = this.starts[from];
    const next = this.starts[through + 1];
    const parts: string[] = [];
    for (const section of this.sections) {
      if (section.index < start.spine || section.linear === false) continue;
      if (section.index > (stop?.spine ?? next?.spine ?? Infinity)) break;
      const here = stop?.spine === section.index;
      if (!here && next?.spine === section.index && !next.id) break;
      const loaded = here ? stop.point.startContainer.ownerDocument : await this.book.load(section.url) as Document;
      if (!loaded?.createRange) throw new Error("This chapter could not be read.");
      const nextHere = !here && next?.spine === section.index ? anchor(loaded, next) : null;
      // The next chapter starts with this file when its anchor is missing.
      if (!here && next?.spine === section.index && !nextHere && next.spine !== start.spine) break;
      const point = here ? stop.point : until(loaded, nextHere);
      parts.push(textBefore(point, section.index === start.spine ? anchor(loaded, start) : null));
    }
    return parts.filter(Boolean).join("\n");
  }
}
