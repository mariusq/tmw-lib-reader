import { lineHeight, type Typography } from "../../../packages/reader-core/comfort";
import { applyReaderWriting, type ReaderWriting } from "../../../packages/reader-core/readerWriting";
export const FONT_SIZE_KEY = "tmw-reader-font-size";
export function readerFontSize(value: string | null): number {
  const size = Number(value);
  return Number.isFinite(size) && size >= 16 && size <= 32 ? Math.round(size) : 20;
}

// Apply before serialization so epub.js measures the horizontal pagination axis.
// This changes only the in-memory presentation; text, ruby and CFIs stay intact.
export function prepareReaderDocument(doc: Document, fontSize: number, fixedLayout = false, mode: ReaderWriting = "horizontal-tb", settings?: Typography) {
  const html = doc.documentElement;
  const body = doc.body ?? doc.querySelector("body");
  if (!body || fixedLayout) return;
  // Android's generic CJK fallback needs a Japanese locale even when the
  // publication omits (or incorrectly declares) its document language.
  for (const element of [html, body]) {
    element.setAttribute("lang", "ja");
    element.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:lang", "ja");
  }
  html.style.setProperty("writing-mode", mode, "important");
  html.style.setProperty("direction", "ltr", "important");
  const style = doc.createElement("style");
  style.setAttribute("data-tmw-reader", "");
  const font = settings?.font === "gothic" ? '"Noto Sans CJK JP","Noto Sans JP",sans-serif' : '"Noto Serif CJK JP","Noto Serif JP",serif';
  style.textContent = `html {color-scheme:light; background:#faf7ef !important;}
    html, body, body * {-webkit-locale:"ja" !important;
      font-family:${font} !important;
      writing-mode:${mode} !important;
      -epub-writing-mode:${mode} !important; -webkit-writing-mode:${mode} !important;
      direction:ltr !important; text-orientation:mixed !important;}
    body {color:#292524 !important; background:#faf7ef !important;
      font-family:${font} !important;
      font-size:${fontSize}px !important;}
    body, p, div, li, blockquote, h1, h2, h3, h4, h5, h6, span {
      text-align:left !important; text-indent:0 !important;
      letter-spacing:normal !important; word-spacing:normal !important;
      white-space:normal !important; line-height:${settings ? lineHeight(settings, "1.8") : "1.8"} !important;
      overflow-wrap:break-word; word-break:normal;}
    p {margin-block:0 1em !important;}
    ruby {ruby-position:over;} rt {font-size:0.55em !important; line-height:1 !important;}
    img,svg {max-width:100%; max-height:100%;} a {color:#92400e;}`;
  doc.querySelector("style[data-tmw-reader]")?.remove();
  (doc.head ?? html).append(style);
  applyReaderWriting(doc, mode);
}
