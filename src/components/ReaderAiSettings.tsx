import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { useAiChoice } from "../lib/useAiChoice";
import { AiChoicePicker } from "./AiChoice";

type Options = { before: number; after: number; language: string; sections: string[]; notes: string; quiz_questions: number; quiz_offer: boolean };

const sections = [
  ["context", "場面と省略された主語", "Context and left-out subjects"],
  ["breakdown", "文の区切りごとの説明", "Part-by-part breakdown"],
  ["grammar", "文法", "Grammar"],
  ["nuance", "ニュアンスと類義語", "Nuance and similar words"],
] as const;

/** Choices for "Analyze with AI" in the reader. Defaults come from the backend. */
export function ReaderAiSettings({ choice, language, onError }: {
  choice: ReturnType<typeof useAiChoice>;
  language: "ja" | "en";
  onError: (message: string) => void;
}) {
  const t = (ja: string, en: string) => (language === "ja" ? ja : en);
  const [options, setOptions] = useState<Options | null>(null);
  useEffect(() => {
    invoke<Options>("reader_ai_options", { tool: "claude" }).then(setOptions).catch((reason) => onError(String(reason)));
  }, [onError]);
  const change = <K extends keyof Options>(key: K, value: Options[K]) => {
    if (!options) return;
    setOptions({ ...options, [key]: value });
    void invoke("set_app_setting", { key: `ai_reader_${key}`, value: String(value) }).catch((reason) => onError(String(reason)));
  };
  const count = (key: "before" | "after", label: string, choices: number[]) => (
    <label>
      {label}
      <select className="control mt-1" value={options?.[key] ?? ""} disabled={!options} onChange={(event) => change(key, Number(event.target.value))}>
        {choices.map((value) => <option key={value} value={value}>{value}</option>)}
      </select>
    </label>
  );
  return (
    <section aria-labelledby="reader-ai-heading" className="mt-6 rounded-xl border border-white/10 bg-stone-900/60 p-5 text-sm">
      <h3 id="reader-ai-heading" className="font-semibold">{t("リーダーでの文の分析", "Sentence analysis in the reader")}</h3>
      <p className="mt-2 mb-4 text-stone-400">
        {t(
          "単語を調べて「Analyze with AI」を押すと、その文と前後の文を選んだ AI に送り、文と単語の意味を説明します。押すたびにプランの使用量に含まれます。追加の質問、「Story so far」、章のクイズにも、同じ AI、言語、希望が使われます。",
          "Look up a word and choose Analyze with AI. The sentence and its neighbours are sent to the AI chosen here, which explains the sentence and the word. Each analysis counts towards your plan's usage. The same AI, language and wishes are used for follow-up questions, Story so far and chapter quizzes.",
        )}
      </p>
      <AiChoicePicker choice={choice} language={language} disabled={false} />
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        {count("before", t("前の文の数", "Sentences before"), [0, 1, 2, 3, 5, 10, 15, 20, 30, 50])}
        {count("after", t("後の文の数", "Sentences after"), [0, 1, 2, 3, 5, 10])}
        <label>
          {t("説明の言語", "Explain in")}
          <select className="control mt-1" value={options?.language ?? "en"} disabled={!options} onChange={(event) => change("language", event.target.value)}>
            <option value="en">{t("英語", "English")}</option>
            <option value="ja">{t("日本語", "Japanese")}</option>
            <option value="no">{t("ノルウェー語", "Norwegian")}</option>
          </select>
        </label>
      </div>
      <fieldset className="mt-4" disabled={!options}>
        <legend>{t("文と単語の意味に加えて表示する項目", "Include, besides the meaning of the sentence and word")}</legend>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
          {sections.map(([id, ja, en]) => (
            <label key={id} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-amber-400"
                checked={options?.sections.includes(id) ?? false}
                onChange={(event) =>
                  change("sections", event.target.checked ? [...(options?.sections ?? []), id] : (options?.sections ?? []).filter((item) => item !== id))
                }
              />
              {t(ja, en)}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-4 block">
        {t("レベルや希望（任意）", "Your level or wishes (optional)")}
        <textarea
          className="control mt-1"
          rows={2}
          maxLength={1000}
          disabled={!options}
          value={options?.notes ?? ""}
          placeholder={t("例：N2 程度。基本的な文法は省略してください。", "For example: I'm around N2. Skip basic grammar.")}
          onChange={(event) => change("notes", event.target.value)}
        />
      </label>
      <h4 className="mt-5 font-semibold">{t("章のクイズ", "Chapter quiz")}</h4>
      <p className="mt-1 text-stone-400">
        {t(
          "読んだ章について、易しい問題から難しい問題まで選択式で出題します。点数はありません。リーダーの「✦ AI」→「Chapter quiz」では、範囲と問題の数を選べます。",
          "Multiple-choice questions about what you have read, from easy to hard. There is no score. ✦ AI → Chapter quiz in the reader lets you choose which part, and another number of questions.",
        )}
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
        <label>
          {t("問題の数", "Questions in a quiz")}
          <select className="control mt-1" value={options?.quiz_questions ?? ""} disabled={!options} onChange={(event) => change("quiz_questions", Number(event.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20].map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2">
          <input type="checkbox" className="accent-amber-400" checked={options?.quiz_offer ?? false} disabled={!options} onChange={(event) => change("quiz_offer", event.target.checked)} />
          {t("章を読み終えたらクイズを提案する（押すまで何も送りません）", "Offer a quiz when a chapter ends (nothing is sent until you accept)")}
        </label>
      </div>
      <p className="mt-3 text-xs text-stone-400">
        {t("項目や思考の深さを減らすと、返答が速くなります。", "Fewer parts and lower effort give a faster answer.")}
      </p>
    </section>
  );
}
