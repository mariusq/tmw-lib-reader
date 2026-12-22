import { useCallback, useEffect, useRef, useState } from "react";
import { textBefore } from "./passageContext";
import { streamAnswer, wasCancelled, type Place, type ReaderAi } from "./readerAi";

export type Recap = {
  recent?: string;
  story?: string[];
  people?: { name?: string; reading?: string; description?: string }[];
  open?: string[];
};
export type RecapState = { recap: Recap; percent: number | null; running: boolean; error?: string; model?: string | null; tokens?: number };

/** The start of the current page; null when it is unknown, because a guess could send spoilers. */
export function pageStart(view: { currentLocation: () => unknown; getRange?: (cfi: string) => Range | undefined } | null): Place | null {
  try {
    const start = (view?.currentLocation() as { start?: { cfi?: string; index?: number } } | undefined)?.start;
    const range = start?.cfi && Number.isInteger(start.index) ? view?.getRange?.(start.cfi) : null;
    return range ? { spine: start!.index!, text: textBefore(range) } : null;
  } catch { return null; }
}

/** The recap stays in memory while the book is open. */
export function useStorySoFar(ai: ReaderAi) {
  const [state, setState] = useState<RecapState | null>(null);
  const previous = useRef<RecapState | null>(null);
  const running = useRef(false);
  const cancel = useCallback(() => ai.cancel("recap"), [ai]);
  useEffect(() => () => { if (running.current) cancel(); }, [cancel]);

  const start = useCallback(async (place: Place | null, percent: number | null) => {
    if (running.current) return;
    if (!place) {
      setState({ recap: {}, percent, running: false, error: "Your place on this page could not be read, so nothing was sent. Turn a page and try again." });
      return;
    }
    running.current = true;
    setState(old => {
      if (old && !old.running && !old.error) previous.current = old;
      return { recap: {}, percent, running: true };
    });
    try {
      const result = await streamAnswer<Recap>(ai, { kind: "recap", place }, recap => setState({ recap, percent, running: true }));
      setState({ recap: result.analysis, percent, running: false, model: result.model, tokens: result.tokens?.total });
    } catch (reason) {
      setState(wasCancelled(reason) ? previous.current : { recap: {}, percent, running: false, error: String(reason) });
    } finally {
      running.current = false;
    }
  }, [ai]);

  return { state, start, cancel };
}
