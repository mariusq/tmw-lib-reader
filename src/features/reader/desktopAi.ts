import { Channel, invoke } from "@tauri-apps/api/core";
import type { AiSlot, Explained, ReaderAi } from "../../../packages/reader-core/readerAi";

const commands = { sentence: "analyze_sentence", question: "ask_about_sentence", recap: "story_so_far", quiz: "quiz_chapter" };
const cancels: Record<AiSlot, string> = { sentence: "cancel_sentence_analysis", recap: "cancel_story_so_far", quiz: "cancel_chapter_quiz" };

/** The AI tool installed on this PC. */
export const desktopAi = (bookId: number): ReaderAi => ({
  ask: <T,>({ kind, ...input }: Parameters<ReaderAi["ask"]>[0], onText: (text: string) => void) => {
    let text = "";
    const pieces = new Channel<string | null>();
    pieces.onmessage = piece => {
      // A repeated attempt starts a new answer.
      text = piece === null ? "" : text + piece;
      onText(text);
    };
    return invoke<Explained<T>>(commands[kind], { bookId, ...input, onText: pieces });
  },
  cancel: kind => { void invoke(cancels[kind]).catch(() => {}); },
});
