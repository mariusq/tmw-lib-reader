import { expect, it } from "vitest";
import { Chapters, type ChapterView, type ReadChapter } from "./chapterText";
import { usable } from "./useChapterQuiz";

const files = [
  "<h1 id='p1'>第一部</h1>",
  "<h2 id='c1'>一</h2><p>朝<ruby>灯<rt>あかり</rt></ruby>。</p>",
  "<p>昼。</p><h2 id='c2'>二</h2><p>夜。</p><h2><a id='c3'></a>三</h2><p>終。</p>",
  "<p>後。</p>",
];
const docs = files.map(html => new DOMParser().parseFromString(html, "text/html"));
const sections = files.map((_, index) => ({ index, href: `text/${index}.xhtml`, url: `/${index}`, linear: true }));
const book = {
  spine: { get: (at: string | number) => sections.find(section => section.index === at || section.href === at) ?? null },
  load: async (url: string) => docs[Number(url.slice(1))],
};
const toc = [
  { label: "第一部", href: "text/0.xhtml", subitems: [
    { label: "一", href: "../text/1.xhtml#c1" }, { label: "二", href: "text/2.xhtml#c2" }, { label: "三", href: "text/2.xhtml#c3" }] },
];
/** A page from one text to another in a file. */
function page(index: number, from: string, to: string): ChapterView {
  const point = (text: string, end: boolean) => {
    const walker = docs[index].createTreeWalker(docs[index].body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.data.includes(text)) continue;
      const range = docs[index].createRange();
      range.setStart(node, node.data.indexOf(text) + (end ? text.length : 0));
      return range;
    }
    throw new Error(text);
  };
  // epub.js reports numbers like these in vertical text.
  const displayed = { page: 5, total: 4 };
  return {
    currentLocation: () => ({ start: { index, cfi: "start" }, end: { index, cfi: "end", displayed } }),
    getRange: cfi => cfi === "start" ? point(from, false) : point(to, true),
  };
}
async function read(view: ChapterView, contents = toc) {
  const scopes = await new Chapters(book, contents).read(view);
  const show = async (chapter: ReadChapter | null) => chapter && [chapter.label, chapter.complete, await chapter.load()];
  return scopes && { current: await show(scopes.current), previous: await show(scopes.previous), all: await show(scopes.upToHere(0)), chapters: scopes.chapters.length };
}

it("follows the table of contents across files and inside one file", async () => {
  // The chapter goes on in the next file, so its last page here is not its end.
  expect(await read(page(1, "一", "。"))).toEqual({
    current: ["一", false, "一\n朝灯。"], previous: ["第一部", true, "第一部"], all: ["第一部 – 一", false, "第一部\n一\n朝灯。"], chapters: 2,
  });
  // It ends halfway down this page, and nothing of the next chapter is included.
  expect(await read(page(2, "昼", "夜"))).toMatchObject({ current: ["一", true, "一\n朝灯。\n昼。"], all: ["第一部 – 一", true, "第一部\n一\n朝灯。\n昼。"] });
  expect(await read(page(2, "二", "二"))).toMatchObject({ current: ["二", false, "二"], previous: ["一", true, "一\n朝灯。\n昼。"], all: ["第一部 – 二", false, "第一部\n一\n朝灯。\n昼。\n二"] });
  // The last chapter runs to the end of the book.
  expect(await read(page(3, "後", "後。"))).toMatchObject({ current: ["三", true, "三\n終。\n後。"], previous: ["二", true, "二\n夜。"] });
});

it("uses the files when there is no table of contents, and nothing when the page is unknown", async () => {
  expect(await read(page(2, "昼", "昼。"), [])).toMatchObject({ current: ["", false, "昼。"], previous: ["", true, "一\n朝灯。"] });
  expect(await read({ currentLocation: () => ({}) })).toBeNull();
});

it("mixes the answers in a stable order and skips unfinished questions", () => {
  const written = Array.from({ length: 40 }, (_, at) => ({ question: `Q${at}`, answer: "a", wrong: ["b", "c", "d"], explanation: "", quote: "" }));
  const places = usable(written).map(question => question.options.indexOf("a"));
  expect(usable(written)).toEqual(usable(written));
  for (const place of [0, 1, 2, 3]) expect(places.filter(at => at === place).length).toBeGreaterThan(3);
  expect(usable([{ question: "Q", answer: "a", wrong: ["a", "b", "c"] }, { question: "Q" }])).toEqual([]);
});
