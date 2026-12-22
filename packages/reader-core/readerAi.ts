import type { Passage } from "./passageContext";
import { partialJson } from "./partialJson";

export type Explained<T> = { analysis: T; model: string | null; tokens: { total: number } | null };
/** Where the page starts: its chapter file, and the text of that file before the page. */
export type Place = { spine: number; text: string };
export type AiRequest =
  | { kind: "sentence"; word: string; passage: Passage }
  | { kind: "question"; word: string; passage: Passage; asked: { explained: string; turns: { question: string; answer: string }[]; question: string } }
  | { kind: "recap"; place: Place }
  | { kind: "quiz"; chapter: { label: string; text: string; questions?: number } };

/** One request of each runs at a time; questions about a sentence share its slot. */
export type AiSlot = "sentence" | "recap" | "quiz";

/** How an app reaches the AI: the PC runs its own tool, the phone asks the PC. */
export type ReaderAi = {
  /** `onText` gets the whole answer as far as it is written. */
  ask: <T>(request: AiRequest, onText: (text: string) => void) => Promise<Explained<T>>;
  /** Questions about a sentence end with it. */
  cancel: (kind: AiSlot) => void;
};

/** Sends one request and shows the answer while it arrives. */
export async function streamAnswer<T>(ai: ReaderAi, request: AiRequest, onPart: (part: Partial<T>) => void): Promise<Explained<T>> {
  let done = false;
  try {
    return await ai.ask<T>(request, text => {
      const part = done ? null : partialJson(text);
      if (part && typeof part === "object") onPart(part as Partial<T>);
    });
  } finally {
    done = true;
  }
}

export const wasCancelled = (reason: unknown) => String(reason) === "Cancelled.";
