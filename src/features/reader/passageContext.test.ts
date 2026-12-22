import { describe, expect, it } from "vitest";
import { passageAt, sentenceAt, textBefore } from "./passageContext";
import { dictionaryTextAt } from "./dictionaryText";

describe("passage context", () => {
  it("reads a chapter up to a point and never past it", () => {
    document.body.innerHTML = "<h1>一章</h1><p><ruby>朝<rt>あさ</rt></ruby>だ。\n起きた。</p><p>秘密<b>の話</b>。</p>";
    const point = document.createRange();
    point.setStart(document.querySelectorAll("p")[1].firstChild!, 1);
    expect(textBefore(point)).toBe("一章\n朝だ。 起きた。\n秘");
    point.setStart(document.querySelectorAll("p")[1], 0);
    expect(textBefore(point)).toBe("一章\n朝だ。 起きた。");
    point.setStart(document.body, 0);
    expect(textBefore(point)).toBe("");
  });
  it("extracts the clicked Japanese sentence including punctuation", () => {
    expect(sentenceAt("前の文。溜息を吐く！次の文。", 5)).toBe("溜息を吐く！");
    expect(sentenceAt("😀。漢字です。", 3)).toBe("漢字です。");
  });
  it("handles missing boundaries and empty text", () => {
    expect(sentenceAt("境界なし", 1)).toBe("境界なし");
    expect(sentenceAt("", 0)).toBe("");
    expect(sentenceAt("a".repeat(5000), 0).length).toBe(4000);
  });
  it("uses ruby-free context even in vertical text", () => {
    document.body.innerHTML = '<p style="writing-mode:vertical-rl">前。<ruby>漢字<rt>かんじ</rt></ruby>を読む。</p>';
    const root = document.querySelector("p")!;
    const node = document.querySelector("ruby")!.firstChild as Text;
    const target = dictionaryTextAt(root, node, 0)!;
    expect(sentenceAt(target.text, target.offset)).toBe("漢字を読む。");
  });
});

describe("text for sentence analysis", () => {
  const page = (html: string) => {
    document.body.innerHTML = html;
    return document.body;
  };
  it("collects neighbours across paragraphs, with the word start and the book's readings", () => {
    const root = page(`<h1>一</h1>\n<p>朝だ。船が出る。</p>\n<p>「<ruby>澪<rt>みお</rt></ruby>、\n急げ！」と叫んだ。返事はない。</p><p>波。</p>`);
    const node = root.querySelectorAll("p")[1].lastChild as Text;
    const click = node.data.indexOf("んだ");
    const found = passageAt(root, node, click, 1, 2, 1)!;
    expect(found.before).toEqual(["朝だ。", "船が出る。"]);
    expect(found.sentence).toBe("「澪、 急げ！」と叫んだ。");
    expect([...found.sentence].slice(found.offset).join("")).toBe("叫んだ。");
    expect(found.after).toEqual(["返事はない。"]);
    expect(found.furigana).toEqual(["澪=みお"]);
    expect(passageAt(root, node, click + 1, 2, 0, 0)!.position).toBe(found.position);
  });
  it("uses the word below when its furigana is clicked", () => {
    const root = page("<p>前。<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を読む。</p>");
    const found = passageAt(root, root.querySelectorAll("rt")[1].firstChild as Text, 0, 0, 5, 5)!;
    expect([found.sentence, found.offset, found.before, found.after]).toEqual(["漢字を読む。", 1, ["前。"], []]);
    expect(found.furigana).toEqual(["漢=かん", "字=じ"]);
  });
  it("separates quotes and line breaks, and counts rare characters once", () => {
    const root = page("<p>「行く。」「待て。」<br/>𠮟る声。</p>");
    const node = root.querySelector("p")!.lastChild as Text;
    const found = passageAt(root, node, 3, 1, 5, 0)!;
    expect([found.sentence, found.offset, found.before]).toEqual(["𠮟る声。", 1, ["「行く。」", "「待て。」"]]);
    expect(passageAt(root, document.createTextNode("x"), 0, 0, 1, 1)).toBeNull();
  });
});
