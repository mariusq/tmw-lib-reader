import { invoke } from "@tauri-apps/api/core";
import type { AiRequest, AiSlot, Explained, ReaderAi } from "../../../packages/reader-core/readerAi";
import type { LocalBook } from "./localBook";

/** One request to the paired PC, which runs its own AI tool. The connection stays in native code. */
export async function askPc<T>(ns: string, request: Record<string, unknown>): Promise<T> {
  const answer = await invoke<T & { error?: string }>("mobile_storage", { args: { action: "ai", ns, request } });
  // Only a job that ended has its error next to `done`; that one is read by the caller.
  if (answer.error && !("done" in answer)) throw answer.error;
  return answer;
}

const sleep = (time: number) => new Promise(resolve => setTimeout(resolve, time));
/** Waits after failed reads, so that a short loss of the connection does not lose the answer. */
const RETRIES = [1000, 2000, 4000, 8000, 15000];

type State = { done: false; seen: number; text: string } | { done: true; result?: Explained<unknown>; error?: string };

export function phoneAi(book: LocalBook["catalog"]): ReaderAi {
  const running: Partial<Record<AiSlot, { job?: string; cancelled: boolean }>> = {};
  const cancelJob = (job: string) => void askPc(book!.ns, { action: "cancel", job }).catch(() => {});
  return {
    ask: async <T,>({ kind, ...input }: AiRequest, onText: (text: string) => void) => {
      if (!book) throw new Error("Open a book from the PC library to use AI.");
      const slot = kind === "question" ? "sentence" : kind;
      const current: { job?: string; cancelled: boolean } = { cancelled: false };
      // The PC replaces the request before this one in the same way.
      const previous = running[slot];
      if (previous) previous.cancelled = true;
      running[slot] = current;
      const { job } = await askPc<{ job: string }>(book.ns, {
        action: kind, bookId: book.id, ...input, ...(kind === "recap" ? { version: book.version } : {}),
      });
      current.job = job;
      if (current.cancelled) cancelJob(job);
      let seen = 0;
      let failures = 0;
      while (!current.cancelled) {
        let state: State;
        try {
          state = await askPc<State>(book.ns, { action: "read", job, seen });
          failures = 0;
        } catch (reason) {
          if (current.cancelled) break;
          if (failures === RETRIES.length) { cancelJob(job); throw reason; }
          await sleep(RETRIES[failures++]);
          continue;
        }
        if (current.cancelled) break;
        if (state.done) {
          if (state.error !== undefined) throw state.error;
          return state.result as Explained<T>;
        }
        seen = state.seen;
        onText(state.text);
        // A few updates a second are enough to read along.
        await sleep(350);
      }
      throw "Cancelled.";
    },
    cancel: kind => {
      const current = running[kind];
      if (!current) return;
      current.cancelled = true;
      if (current.job) cancelJob(current.job);
    },
  };
}
