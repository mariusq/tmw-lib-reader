import { useCallback, useEffect, useRef, useState } from "react";
import type { Passage } from "./passageContext";
import { streamAnswer, wasCancelled, type ReaderAi } from "./readerAi";

/** Every field can be missing while the answer is still arriving. */
export type Answer = {
  translation?: string;
  explanation?: string;
  word?: { form?: string; reading?: string; type?: string; meaning?: string };
  context?: string;
  breakdown?: { text?: string; reading?: string; meaning?: string }[];
  grammar?: { pattern?: string; explanation?: string }[];
  nuance?: string;
};
export type Turn = { question: string; answer: string; running: boolean; error?: string };
export type Analysis = {
  /** The word clicked in it starts at `offset`. */
  passage: Passage;
  word: string;
  answer: Answer;
  /** Questions asked about it afterwards. */
  turns: Turn[];
  running: boolean;
  error?: string;
  model?: string | null;
  tokens?: number;
};

/** Answers stay in memory while the book is open, so looking at a word again is free. */
export function useSentenceAnalysis(ai: ReaderAi) {
  const [entries, setEntries] = useState<Record<string, Analysis>>({});
  const running = useRef(0);

  const cancel = useCallback(() => ai.cancel("sentence"), [ai]);
  // Closing the book ends a request nobody can see any more.
  useEffect(() => () => { if (running.current) cancel(); }, [cancel]);

  const change = useCallback((key: string, update: (entry: Analysis) => Partial<Analysis>) =>
    setEntries(all => all[key] ? { ...all, [key]: { ...all[key], ...update(all[key]) } } : all), []);

  const start = useCallback(async (key: string, word: string, read: (before: number, after: number) => Passage | null) => {
    // The backend cuts this down to the numbers chosen in Settings.
    const found = read(50, 10);
    if (!found) return;
    const { before, sentence, after, offset, furigana } = found;
    const passage = { before, sentence, after, offset, furigana };
    setEntries(all => ({ ...all, [key]: { passage, word, answer: {}, turns: [], running: true } }));
    running.current++;
    try {
      const result = await streamAnswer<Answer>(ai, { kind: "sentence", word, passage }, answer => change(key, () => ({ answer })));
      change(key, () => ({ answer: result.analysis, model: result.model, tokens: result.tokens?.total, running: false }));
    } catch (reason) {
      if (wasCancelled(reason))
        setEntries(all => Object.fromEntries(Object.entries(all).filter(([id]) => id !== key)));
      else change(key, () => ({ answer: {}, running: false, error: String(reason) }));
    } finally {
      running.current--;
    }
  }, [ai, change]);

  /** Asks about a finished analysis. A question that failed before is asked again in its place. */
  const ask = useCallback(async (key: string, entry: Analysis, question: string) => {
    const turns = entry.turns.filter(turn => !turn.error);
    const update = (turn: Partial<Turn>) =>
      change(key, current => ({ turns: current.turns.map((old, index) => index === turns.length ? { ...old, ...turn } : old) }));
    change(key, () => ({ turns: [...turns, { question, answer: "", running: true }] }));
    running.current++;
    try {
      const result = await streamAnswer<string>(ai, {
        kind: "question", word: entry.word, passage: entry.passage,
        asked: { explained: JSON.stringify(entry.answer), turns: turns.map(turn => ({ question: turn.question, answer: turn.answer })), question },
      }, part => update({ answer: (part as { answer?: string }).answer ?? "" }));
      update({ answer: result.analysis, running: false });
      change(key, current => ({ tokens: (current.tokens ?? 0) + (result.tokens?.total ?? 0) || undefined }));
    } catch (reason) {
      if (wasCancelled(reason)) change(key, () => ({ turns }));
      else update({ answer: "", running: false, error: String(reason) });
    } finally {
      running.current--;
    }
  }, [ai, change]);

  return { entries, start, ask, cancel };
}
