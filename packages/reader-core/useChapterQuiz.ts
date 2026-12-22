import { useCallback, useEffect, useRef, useState } from "react";
import type { ReadChapter } from "./chapterText";
import { streamAnswer, wasCancelled, type ReaderAi } from "./readerAi";

type Written = { question?: string; answer?: string; wrong?: string[]; explanation?: string; quote?: string };
export type QuizQuestion = { question: string; answer: string; options: string[]; explanation: string; quote: string };
export type QuizState = {
  chapter: ReadChapter;
  questions: QuizQuestion[];
  /** The question on screen. */
  at: number;
  /** The chosen answers; null is "I don't know". */
  picks: Record<number, string | null>;
  running: boolean;
  error?: string;
  model?: string | null;
  tokens?: number;
};

/** An order that looks random but stays the same while the answer arrives. */
function mixed(question: string, answers: string[]) {
  const place = (text: string) => {
    let hash = 2166136261;
    for (const c of question + text) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
    hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
    return (hash ^ (hash >>> 13)) >>> 0;
  };
  return [...answers].sort((a, b) => place(a) - place(b) || (a < b ? -1 : 1));
}

/** Questions that can be shown, by the same rules as `check` in `ai_quiz.rs`. */
export function usable(written: Written[] | undefined): QuizQuestion[] {
  return (Array.isArray(written) ? written : []).flatMap(item => {
    const question = item?.question?.trim();
    const answer = item?.answer?.trim();
    const answers = [...new Set([answer, ...(item?.wrong ?? []).map(wrong => wrong?.trim())])];
    if (!question || !answer || answers.length !== 4 || answers.some(text => !text)) return [];
    return [{ question, answer, options: mixed(question, answers as string[]), explanation: item.explanation?.trim() ?? "", quote: item.quote?.trim() ?? "" }];
  });
}

/** The quiz stays in memory while the book is open. */
export function useChapterQuiz(ai: ReaderAi) {
  const [state, setState] = useState<QuizState | null>(null);
  const previous = useRef<QuizState | null>(null);
  const running = useRef(false);
  const cancel = useCallback(() => ai.cancel("quiz"), [ai]);
  useEffect(() => () => { if (running.current) cancel(); }, [cancel]);

  const start = useCallback(async (chapter: ReadChapter, count?: number) => {
    if (running.current) return;
    running.current = true;
    setState(old => {
      if (old && !old.running && !old.error) previous.current = old;
      return { chapter, questions: [], at: 0, picks: {}, running: true };
    });
    try {
      const text = await chapter.load();
      const result = await streamAnswer<{ questions: Written[] }>(ai, { kind: "quiz", chapter: { label: chapter.label, text, questions: count } }, part => {
        // The last question is still being written, and its quote has not been checked.
        const questions = usable(part.questions?.slice(0, -1)).map(question => ({ ...question, quote: "" }));
        setState(old => old && (questions.length > old.questions.length ? { ...old, questions } : old));
      });
      setState(old => old && {
        ...old, questions: usable(result.analysis.questions), running: false, model: result.model, tokens: result.tokens?.total,
      });
    } catch (reason) {
      setState(wasCancelled(reason) ? previous.current
        : { chapter, questions: [], at: 0, picks: {}, running: false, error: String(reason).replace(/^Error: /, "") });
    } finally {
      running.current = false;
    }
  }, [ai]);

  /** The first answer counts, because the right one is shown after it. */
  const pick = useCallback((answer: string | null) => setState(old =>
    old && !(old.at in old.picks) ? { ...old, picks: { ...old.picks, [old.at]: answer } } : old), []);
  const show = useCallback((at: number) => setState(old => old && { ...old, at }), []);

  return { state, start, cancel, pick, show };
}
