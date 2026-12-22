import { expect, it } from "vitest";
import { partialJson } from "./partialJson";

it("reads every beginning of an answer without losing finished parts", () => {
  const full = { translation: 'He said "no\\".\n噂', word: { form: "噂", list: [{ a: "x, {y" }, { a: "z" }] }, end: "" };
  const text = JSON.stringify(full);
  let best = 0;
  for (let i = 1; i <= text.length; i++) {
    const answer = partialJson(text.slice(0, i)) as { translation?: string } | null;
    expect(answer).not.toBeNull();
    const length = answer!.translation?.length ?? 0;
    expect(length).toBeGreaterThanOrEqual(best);
    best = length;
  }
  expect(partialJson(text)).toEqual(full);
  expect(partialJson('{"a":"\\u30')).toEqual({ a: "" });
  expect(partialJson("")).toBeNull();
});
