/** Offsets use Unicode code points, matching the dictionary tokenizer. */
export function sentenceAt(text: string, offset: number): string {
  const characters = [...text];
  const position = Math.max(0, Math.min(offset, characters.length - 1));
  const boundary = /[。！？!?\n]/u;
  let start = position;
  while (start > 0 && !boundary.test(characters[start - 1])) start--;
  let end = position;
  while (end < characters.length && !boundary.test(characters[end])) end++;
  // An unusually long paragraph must still retain the clicked word.
  start = Math.max(start, position - 2000);
  return characters
    .slice(start, Math.min(end + 1, characters.length, start + 4000))
    .join("")
    .trim();
}

export type Passage = {
  before: string[];
  sentence: string;
  after: string[];
  /** Start of the clicked word in the sentence, in Unicode code points. */
  offset: number;
  /** The book's own readings, as "漢字=かんじ". */
  furigana: string[];
};

const BLOCKS = "p,div,li,td,th,dt,dd,h1,h2,h3,h4,h5,h6,blockquote,section,article,body";
// Closing brackets belong to the sentence, and 「…。」と言った stays in one piece.
const SENTENCE = /(?:[^。！？!?\n]|[。！？!?]+[」』）】〉》]+(?=[とっ]))+(?:[。！？!?]+[」』）】〉》]*)?/gu;

/** The text of a chapter file before a point, such as the start of the page, without furigana.
 * It begins at `from` when that is given. */
export function textBefore(point: Range, from: Element | null = null): string {
  const doc = point.startContainer.ownerDocument ?? point.startContainer as Document;
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
  let text = "";
  let block: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const here = node === point.startContainer;
    // Never read past the point: what follows could be a spoiler.
    if (!here && point.comparePoint(node, 0) >= 0) break;
    if (from && !(from.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const parent = node.parentElement;
    if (!parent?.closest("rt,rp,script,style")) {
      const own = parent?.closest(BLOCKS) ?? null;
      if (own !== block) { text += "\n"; block = own; }
      text += (here ? node.data.slice(0, point.startOffset) : node.data).replace(/[\r\n\t]/g, " ");
    }
    if (here) break;
  }
  return text.replace(/\s*\n\s*/g, "\n").trim();
}

/** The clicked sentence with its neighbours, across paragraphs but within one chapter file.
 * `back` moves from the click to the start of the word, in code points. */
export function passageAt(
  root: Element, target: Text, targetOffset: number, back: number, before: number, after: number,
): Passage & { position: number } | null {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: node => /^(script|style|rp)$/i.test((node as Element).localName ?? "")
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  let text = "";
  let click = -1;
  let block: Element | null = null;
  let base = 0;
  const readings: { at: number; pair: string }[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) {
      const element = node as Element;
      const name = element.localName.toLowerCase();
      if (name === "br") text += "\n";
      else if (name === "ruby") base = text.length;
      else if (name === "rt") {
        const word = text.slice(base).trim();
        const reading = element.textContent?.trim();
        if (word && reading) readings.push({ at: base, pair: `${word}=${reading}` });
        if (element.contains(target)) click = base;
        base = text.length;
      }
      continue;
    }
    const parent = node.parentElement;
    if (parent?.closest("rt")) continue;
    const own = parent?.closest(BLOCKS) ?? null;
    if (own !== block) {
      // The rest of a long chapter is not needed.
      if (click >= 0 && text.length > click + 20_000) break;
      text += "\n";
      if (base === text.length - 1) base = text.length;
      block = own;
    }
    if (node === target) click = text.length + targetOffset;
    // Line breaks in the source are only layout; the length must stay the same.
    text += (node as Text).data.replace(/[\r\n\t]/g, " ");
  }
  if (click < 0) return null;
  const position = back > 0 ? click - [...text.slice(0, click)].slice(-back).join("").length : click;
  const sentences = [...text.matchAll(SENTENCE)].filter(match => match[0].trim());
  let index = sentences.findIndex(match => position < match.index + match[0].length);
  if (index < 0) index = sentences.length - 1;
  const clicked = sentences[index];
  if (!clicked) return null;
  const first = Math.max(0, index - before);
  const last = Math.min(sentences.length - 1, index + after);
  const from = sentences[first].index;
  const to = sentences[last].index + sentences[last][0].length;
  const leading = clicked[0].length - clicked[0].trimStart().length;
  const clean = (list: RegExpExecArray[]) => list.map(match => match[0].trim());
  return {
    before: clean(sentences.slice(first, index)),
    sentence: clicked[0].trim(),
    after: clean(sentences.slice(index + 1, last + 1)),
    offset: [...text.slice(clicked.index + leading, Math.max(position, clicked.index + leading))].length,
    furigana: [...new Set(readings.filter(({ at }) => at >= from && at < to).map(({ pair }) => pair))],
    position,
  };
}
