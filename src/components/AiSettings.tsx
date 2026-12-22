import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useAiChoice } from "../lib/useAiChoice";
import { AiChoicePicker } from "./AiChoice";
import { ReaderAiSettings } from "./ReaderAiSettings";

type Reply = { text: string; elapsedMs: number };

const setup: Record<string, { install: string; signIn: string }> = {
  claude: { install: "irm https://claude.ai/install.ps1 | iex", signIn: '& "$env:USERPROFILE\\.local\\bin\\claude.exe" auth login' },
  codex: { install: "npm install -g @openai/codex", signIn: "codex login" },
};
const vocabularyKey = "ai_vocabulary_limit";

export function AiSettings({ language }: { language: "ja" | "en" }) {
  const t = (ja: string, en: string) => (language === "ja" ? ja : en);
  const [reply, setReply] = useState<Reply | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const choice = useAiChoice(setError);
  const readerChoice = useAiChoice(setError, "ai_reader_");
  const { tool, toolId, model, effort, refresh } = choice;
  const [vocabulary, setVocabulary] = useState<string | null>(null);
  useEffect(() => {
    // Without a saved limit the backend uses 300.
    invoke<string | null>("get_app_setting", { key: vocabularyKey }).then((saved) => setVocabulary(saved ?? "300")).catch((reason) => setError(String(reason)));
  }, []);
  const clear = () => {
    setReply(null);
    setError("");
  };
  const sendTest = async () => {
    setBusy(true);
    setReply(null);
    setError("");
    try {
      setReply(await invoke<Reply>("send_ai_test", { tool: toolId, model, effort }));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <section className="rounded-xl border border-white/10 bg-stone-900/60 p-5 text-sm">
      <h3 className="mb-4 font-semibold">{t("接続と本の分析", "Connection and book reports")}</h3>
      <AiChoicePicker choice={choice} language={language} disabled={busy} onChange={clear} />
      <label className="mt-4 block sm:max-w-xs">
        {t("詳細レポートの最大単語数", "Most words in a Full report")}
        <select
          className="control mt-1"
          value={vocabulary ?? ""}
          disabled={vocabulary === null}
          onChange={(event) => {
            setVocabulary(event.target.value);
            void invoke("set_app_setting", { key: vocabularyKey, value: event.target.value }).catch((reason) => setError(String(reason)));
          }}
        >
          {[50, 100, 150, 200, 300, 400, 500].map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <p className="mt-2 text-xs text-stone-400">
        {t("単語が少ないほど早く終わります。次のレポートから適用されます。", "Fewer words finish sooner. Applies from the next report.")}
      </p>
      {tool && !tool.installed && (
        <div className="mt-4 text-stone-300">
          <p>
            {t(
              "PowerShell で次を順に実行し、サインインしてから「再確認」を押してください。",
              "Run these in PowerShell, sign in, then choose Check again.",
            )}
          </p>
          <code className="mt-2 block select-all rounded bg-black/30 p-2">{setup[tool.id].install}</code>
          <code className="mt-2 block select-all rounded bg-black/30 p-2">{setup[tool.id].signIn}</code>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button className="primary disabled:opacity-50" disabled={busy || !tool?.installed} onClick={() => void sendTest()}>
          {busy ? t("返答を待っています…", "Waiting for reply…") : t("テストを送信", "Send test prompt")}
        </button>
        <button
          className="rounded-xl border border-white/15 px-4 py-2 hover:bg-white/5 disabled:opacity-50"
          disabled={busy}
          onClick={() => {
            setError("");
            void refresh();
            void readerChoice.refresh();
          }}
        >
          {t("再確認", "Check again")}
        </button>
      </div>
      <p className="mt-3 text-xs text-stone-400">
        {t(
          "短いテスト文だけを送信します。本の内容は送信しません。ご利用プランの使用量に含まれます。",
          "Sends only a short test message, never book content. It counts towards your plan's usage.",
        )}
      </p>
      {reply && (
        <div role="status" className="mt-4 rounded-lg border border-white/10 bg-black/20 p-3">
          <p className="whitespace-pre-wrap">{reply.text}</p>
          <p className="mt-2 text-xs text-stone-400">{(reply.elapsedMs / 1000).toFixed(1)} s</p>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-4 whitespace-pre-wrap break-words text-red-300">
          {error}
        </p>
      )}
    </section>
    <ReaderAiSettings choice={readerChoice} language={language} onError={setError} />
    </>
  );
}
