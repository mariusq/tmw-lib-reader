import { useEffect, useState, type RefObject } from "react";
import type { Rendition } from "epubjs";

export const options = {
  font: { gothic: "Gothic", mincho: "Mincho" },
  "line-height": { normal: "Default", "1.5": "1.5", "1.75": "1.75", "2": "2.0", "2.25": "2.25" },
  margin: { narrow: "Narrow", normal: "Normal", wide: "Wide" },
};
export type Typography = { [K in keyof typeof options]: keyof typeof options[K] };

export function loadTypography(font: Typography["font"]): Typography {
  function read<K extends keyof Typography>(key: K, fallback: Typography[K]): Typography[K] {
    const value = localStorage.getItem("tmw-reader-" + key);
    return value && Object.prototype.hasOwnProperty.call(options[key], value) ? value as Typography[K] : fallback;
  }
  return { font: read("font", font), "line-height": read("line-height", "normal"), margin: read("margin", "normal") };
}

export function lineHeight(settings: Typography, fallback: string) {
  return settings["line-height"] === "normal" ? fallback : settings["line-height"];
}

// Keep annotations in the layout. Holding the button only changes visibility.
export function usePeek(view: RefObject<Rendition | null>) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!active) return;
    const docs = ((view.current?.getContents?.() ?? []) as unknown as { document: Document }[]).map(c => c.document);
    docs.forEach(doc => doc.documentElement.setAttribute("data-tmw-peek", "true"));
    const end = () => setActive(false);
    window.addEventListener("blur", end);
    document.addEventListener("visibilitychange", end);
    return () => {
      docs.forEach(doc => doc.documentElement.removeAttribute("data-tmw-peek"));
      window.removeEventListener("blur", end);
      document.removeEventListener("visibilitychange", end);
    };
  }, [active, view]);
  return { active, setActive };
}

// Only reuse local, already resolved EPUB resources. Never render book markup.
export function illustrationSource(target: Element) {
  if (target.closest("a,button,input,textarea,select,rt,rp")) return;
  const image = target.closest("img,image");
  const url = image?.getAttribute("src") || image?.getAttribute("href") ||
    image?.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  return url && /^(blob:|data:image\/)/i.test(url) ? url : null;
}
