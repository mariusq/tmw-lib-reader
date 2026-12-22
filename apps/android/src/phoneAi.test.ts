import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { AiRequest } from "../../../packages/reader-core/readerAi";
import { phoneAi } from "./phoneAi";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

const book = { ns: "pc", id: "one", version: "sha256-x" };
const recap: AiRequest = { kind: "recap", place: { spine: 2, text: "前" } };
type Asked = { action: string; job?: string; seen?: number };
function pc(answer: (request: Asked) => unknown) {
  const asked: Asked[] = [];
  vi.mocked(invoke).mockImplementation(async (_, input) => {
    const { request } = (input as { args: { request: Asked } }).args;
    asked.push(request);
    return answer(request);
  });
  return asked;
}

it("survives a short loss of the connection and sends the version of the phone's copy", async () => {
  let reads = 0;
  const asked = pc(request => {
    if (request.action === "recap") return { job: "j" };
    if (++reads === 2) throw "PC unavailable.";
    return reads < 3 ? { done: false, seen: 7, text: "part" } : { done: true, result: { analysis: { recent: "x" }, model: null, tokens: null } };
  });
  const texts: string[] = [];
  const result = phoneAi(book).ask(recap, text => texts.push(text));
  await vi.advanceTimersByTimeAsync(2000);
  expect((await result).analysis).toEqual({ recent: "x" });
  expect(texts).toEqual(["part"]);
  expect(asked[0]).toEqual({ action: "recap", bookId: "one", version: "sha256-x", place: { spine: 2, text: "前" } });
  expect(asked.map(request => request.seen)).toEqual([undefined, 0, 7, 7]);
});

it("gives up after repeated failures and ends the job on the PC", async () => {
  const asked = pc(request => {
    if (request.action === "read") throw "PC unavailable.";
    return { job: "j" };
  });
  const result = expect(phoneAi(book).ask(recap, vi.fn())).rejects.toBe("PC unavailable.");
  await vi.advanceTimersByTimeAsync(60_000);
  await result;
  expect(asked[asked.length - 1]).toEqual({ action: "cancel", job: "j" });
});

it("cancels also when the PC has not confirmed the start yet, and shows errors of the PC", async () => {
  let confirm: (value: unknown) => void = () => {};
  const asked = pc(request => request.action === "recap" ? new Promise(resolve => { confirm = resolve; }) : {});
  const ai = phoneAi(book);
  const result = expect(ai.ask(recap, vi.fn())).rejects.toBe("Cancelled.");
  ai.cancel("recap");
  confirm({ job: "j" });
  await result;
  expect(asked.map(request => request.action)).toEqual(["recap", "cancel"]);

  pc(() => ({ error: "This book is no longer in the PC's catalog." }));
  await expect(phoneAi(book).ask(recap, vi.fn())).rejects.toContain("no longer");
  pc(request => request.action === "read" ? { done: true, error: "Too little text." } : { job: "j" });
  await expect(phoneAi(book).ask(recap, vi.fn())).rejects.toBe("Too little text.");
});
