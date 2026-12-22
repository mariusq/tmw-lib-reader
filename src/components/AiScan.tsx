import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useAiChoice } from "../lib/useAiChoice";
import { useAiScan, type Scan, type ScanRow } from "../lib/useAiScan";
import { AiChoicePicker } from "./AiChoice";
import { clock } from "./AiReport";

const MAX_BOOKS = 1_000;
const countKey = "tmw-ai-scan-count";
const atOnceKey = "tmw-ai-scan-at-once";
const atOnceOptions = ["1", "2", "3", "4", "5"];
const orderKey = "tmw-ai-scan-order";
const unsureKey = "tmw-ai-scan-keep-unsure";
const quiet = "rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-50";
const fieldNames = {
  title: ["タイトル", "Title"],
  creator: ["著者", "Author"],
  seriesName: ["シリーズ", "Series"],
  volumeLabel: ["巻", "Volume"],
} as const;
type Language = "ja" | "en";
const translate = (language: Language) => (ja: string, en: string) => (language === "ja" ? ja : en);
const number = (value: number) => value.toLocaleString("en");

/** Shown in the sidebar while a scan runs. */
export function AiScanIndicator({ language, onOpen, onBook }: { language: Language; onOpen: () => void; onBook: () => void }) {
  const { status } = useAiScan({ details: false, onBook });
  const scan = status?.scan;
  if (!scan?.active) return null;
  return (
    <button className="scan-indicator" onClick={onOpen}>
      <span className="scan-indicator-dot" aria-hidden="true" />
      {translate(language)("AIスキャン", "AI scan")} · {scan.done + scan.failed} / {scan.target}
    </button>
  );
}

/** Quick reports for a chosen number of books without one, using the suggested details at once. */
export function AiScan({ language, onOpenBook, onChanged }: { language: Language; onOpenBook: (id: number) => void; onChanged: () => void }) {
  const t = translate(language);
  const [error, setError] = useState("");
  const choice = useAiChoice(setError);
  const { status, now, refresh } = useAiScan({ details: true, onError: setError });
  const [count, setCount] = useState(() => localStorage.getItem(countKey) ?? "20");
  const [atOnce, setAtOnce] = useState(() => {
    const saved = localStorage.getItem(atOnceKey) ?? "";
    return atOnceOptions.includes(saved) ? saved : "3";
  });
  const [order, setOrder] = useState(() => (localStorage.getItem(orderKey) === "folder" ? "folder" : "recent"));
  const [keepUnsure, setKeepUnsure] = useState(() => localStorage.getItem(unsureKey) === "true");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const scan = status?.scan;
  const remaining = status?.remaining ?? null;
  const books = Number(count);
  const valid = Number.isInteger(books) && books >= 1 && books <= MAX_BOOKS;
  const planned = remaining === null ? books : Math.min(books, remaining);
  const tool = choice.tool?.label ?? "AI";
  const run = async (command: string, options?: Record<string, unknown>) => {
    setError("");
    setBusy(true);
    try {
      await invoke(command, options);
    } catch (reason) {
      setError(String(reason));
    }
    await refresh();
    setBusy(false);
  };
  const start = () => {
    setConfirming(false);
    void run("start_ai_scan", { count: books, atOnce: Number(atOnce), byFolder: order === "folder", keepWhenUnsure: keepUnsure, tool: choice.toolId, model: choice.model, effort: choice.effort });
  };
  return (
    <div className="max-w-4xl">
      <h1 className="text-2xl font-semibold">{t("AIスキャン", "AI scan")}</h1>
      <p className="mt-2 text-sm text-stone-400">
        {t("AIレポートがまだない本にクイックレポートを作成し、タイトル・著者・シリーズ・巻を修正します。", "Makes a Quick report for books that have no AI report yet, and corrects their title, author, series and volume.")}
      </p>
      {remaining !== null && <p className="mt-2 text-sm text-stone-300">{t(`レポートのない本：${number(remaining)} 冊`, `${number(remaining)} ${remaining === 1 ? "book has" : "books have"} no report yet.`)}</p>}
      {error && <p role="alert" className="mt-4 whitespace-pre-wrap break-words text-sm text-red-300">{error}</p>}
      {scan?.active ? (
        <Running scan={scan} now={now} current={status?.current ?? []} language={language} busy={busy} onStop={(now) => void run("stop_ai_scan", { now })} />
      ) : (
        <section className="mt-6 rounded-xl border border-white/10 bg-stone-900/50 p-5 text-sm" aria-label={t("スキャンの設定", "Scan settings")}>
          <fieldset disabled={confirming || busy} className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-4">
              <label>{t("本の数", "Number of books")}
                <input type="number" min={1} max={MAX_BOOKS} className="control mt-1" value={count} onChange={(event) => { setCount(event.target.value); localStorage.setItem(countKey, event.target.value); }} />
              </label>
              <label>{t("同時に処理する本", "Books at once")}
                <select className="control mt-1" aria-describedby="ai-scan-at-once" value={atOnce} onChange={(event) => { setAtOnce(event.target.value); localStorage.setItem(atOnceKey, event.target.value); }}>
                  {atOnceOptions.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label className="sm:col-span-2">{t("順番", "Start with")}
                <select className="control mt-1" value={order} onChange={(event) => { setOrder(event.target.value); localStorage.setItem(orderKey, event.target.value); }}>
                  <option value="recent">{t("最近追加した本", "Recently added books")}</option>
                  <option value="folder">{t("フォルダー順（シリーズをまとめて）", "Folder order (keeps series together)")}</option>
                </select>
              </label>
            </div>
            <p id="ai-scan-at-once" className="-mt-2 text-xs text-stone-400">{t("同時に処理する本が多いほど速く終わりますが、プランの上限にも早く達します。シリーズ名をそろえるため、同じシリーズや著者の本は1冊ずつ処理します。", "More books at once is faster, but reaches your plan's limit sooner. Books by the same author or in the same series still go one at a time, so their names match.")}</p>
            <AiChoicePicker choice={choice} language={language} disabled={confirming || busy} />
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={keepUnsure} onChange={(event) => { setKeepUnsure(event.target.checked); localStorage.setItem(unsureKey, String(event.target.checked)); }} />
              {t("AIに自信がない場合は、今の情報を残す", "Keep the current details when the AI is unsure")}
            </label>
          </fieldset>
          {choice.tool && !choice.tool.installed && <p className="mt-3 text-amber-200">{t(`先に「設定 → AI」で ${tool} を設定してください。`, `Set up ${tool} under Settings → AI first.`)}</p>}
          {!valid && <p className="mt-3 text-amber-200">{t(`1〜${MAX_BOOKS} の数を入力してください。`, `Enter a number from 1 to ${number(MAX_BOOKS)}.`)}</p>}
          {confirming ? (
            <div role="alertdialog" aria-label={t("上書きの確認", "Confirm overwrite")} className="mt-5 rounded-lg border border-amber-300/40 bg-amber-300/10 p-4">
              <p className="font-semibold text-amber-200">{t(`最大 ${number(planned)} 冊の情報を上書きします`, `This overwrites the details of up to ${number(planned)} ${planned === 1 ? "book" : "books"}`)}</p>
              <ul className="mt-2 grid list-disc gap-1 pl-5 text-stone-200">
                <li>{t("AIのタイトル・著者・シリーズ・巻が、1冊ずつ確認せずに今の情報と置き換わります。間違うこともあります。", "The AI's title, author, series and volume replace what the library shows now, without asking for each book. It can be wrong.")}</li>
                <li>{t("自分で入力した修正は残ります。EPUBファイルは変更されません。", "Corrections you typed yourself are kept, and EPUB files are not changed.")}</li>
                <li>{t("スキャン後に、1冊ずつ、またはまとめて元に戻せます。", "You can undo it afterwards, for one book or for the whole scan.")}</li>
                <li>{t(`各本の抜粋、または漫画の最初の3ページを ${tool} に送り、プランの利用枠を使います。`, `Excerpts of each book, or the first 3 pages of manga, are sent to ${tool} and use your plan.`)}</li>
              </ul>
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="primary" autoFocus onClick={start}>{t("スキャンして上書き", "Scan and overwrite")}</button>
                <button className={quiet} onClick={() => setConfirming(false)}>{t("キャンセル", "Cancel")}</button>
              </div>
            </div>
          ) : (
            <button className="primary mt-5 disabled:opacity-50" disabled={!valid || busy || !choice.tool?.installed || remaining === 0} onClick={() => setConfirming(true)}>
              {t(`${valid ? number(planned) : ""} 冊をスキャン…`, `Scan ${valid ? number(planned) : ""} ${planned === 1 ? "book" : "books"}…`)}
            </button>
          )}
        </section>
      )}
      {scan && (scan.rows.length > 0 || !scan.active) && <Results scan={scan} language={language} busy={busy} onOpenBook={onOpenBook} onUndo={() => void run("undo_ai_scan").then(onChanged)} />}
    </div>
  );
}

const tokensText = (scan: Scan, language: Language) =>
  scan.tokens ? translate(language)(` · ${number(scan.tokens.total)} トークン`, ` · ${number(scan.tokens.total)} tokens`) : "";

function Running({ scan, now, current, language, busy, onStop }: { scan: Scan; now: number; current: { title: string; progress: { steps: { text: string }[]; quietSeconds: number } }[]; language: Language; busy: boolean; onStop: (now: boolean) => void }) {
  const t = translate(language);
  const finished = scan.done + scan.failed;
  const elapsed = Math.max(0, Math.round(now - scan.startedAt));
  const left = finished ? Math.round((elapsed / finished) * (scan.target - finished) / 60) : null;
  const several = current.length > 1;
  return (
    <section className="mt-6 rounded-xl border border-amber-300/30 bg-amber-300/10 p-5 text-sm" aria-label={t("スキャン中", "Scan in progress")}>
      <p className="font-semibold">{t(`${scan.target} 冊中 ${finished} 冊完了`, `${finished} of ${scan.target} books done`)} · {clock(elapsed)}{tokensText(scan, language)}</p>
      <div role="progressbar" aria-label={t("進行状況", "Scan progress")} aria-valuemin={0} aria-valuemax={scan.target} aria-valuenow={finished} className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-amber-400" style={{ width: `${(finished / scan.target) * 100}%` }} />
      </div>
      {left !== null && <p className="mt-1 text-xs text-stone-400">{left < 1 ? t("残り1分未満", "Less than a minute left") : t(`残り約 ${left} 分`, `About ${left} ${left === 1 ? "minute" : "minutes"} left`)}</p>}
      {current.length > 0 && (
        <ul className="mt-3 grid gap-2" aria-label={t("処理中の本", "Books being scanned")}>
          {current.map(({ title, progress }, index) => {
            const step = progress.steps[progress.steps.length - 1]?.text;
            return <li key={`${index}:${title}`} className="break-words"><span lang="ja">{title}</span>{step && <span className="block text-xs text-stone-400">{step} · {t(`最後の動き：${progress.quietSeconds} 秒前`, `last activity ${progress.quietSeconds} s ago`)}</span>}</li>;
          })}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {scan.stopping ? <span>{several ? t("処理中の本のあとで停止します。", "Stopping after these books.") : t("この本のあとで停止します。", "Stopping after this book.")}</span> : <button className={quiet} disabled={busy} onClick={() => onStop(false)}>{several ? t("処理中の本のあとで停止", "Stop after these books") : t("この本のあとで停止", "Stop after this book")}</button>}
        <button className={quiet} disabled={busy} onClick={() => onStop(true)}>{t("今すぐ停止", "Stop now")}</button>
      </div>
      <p className="mt-3 text-xs text-stone-400">{t("このページを離れても続きます。アプリを閉じると停止します。", "It continues when you leave this page, and stops when you close the app.")}</p>
    </section>
  );
}

function Results({ scan, language, busy, onOpenBook, onUndo }: { scan: Scan; language: Language; busy: boolean; onOpenBook: (id: number) => void; onUndo: () => void }) {
  const t = translate(language);
  const [undoing, setUndoing] = useState(false);
  const changed = scan.rows.filter((row) => row.changes.length > 0 && !row.undone).length;
  const skipped = scan.rows.filter((row) => row.error).length;
  return (
    <section className="mt-8 text-sm" aria-label={t("結果", "Results")}>
      <h2 className="text-lg font-semibold">{scan.active ? t("これまでの結果", "Results so far") : t("前回のスキャン", "Last scan")}</h2>
      <p role="status" className="mt-1 text-stone-400">
        {t(`${scan.done} 冊をスキャン、${changed} 冊を変更${skipped ? `、${skipped} 冊は失敗` : ""}`, `${scan.done} scanned, ${changed} changed${skipped ? `, ${skipped} could not be scanned` : ""}`)}{!scan.active && tokensText(scan, language)}
      </p>
      {scan.problem && <p role="alert" className="mt-2 whitespace-pre-wrap break-words text-red-300">{t("エラーのため停止しました：", "Stopped because of an error: ")}{scan.problem}</p>}
      {!scan.active && changed > 0 && (undoing ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span>{t(`${changed} 冊のAIの情報を取り消しますか？レポートは残ります。`, `Undo the AI details of ${changed} ${changed === 1 ? "book" : "books"}? The reports stay.`)}</span>
          <button className={quiet} disabled={busy} onClick={() => { setUndoing(false); onUndo(); }}>{t("取り消す", "Undo")}</button>
          <button className={quiet} onClick={() => setUndoing(false)}>{t("残す", "Keep")}</button>
        </div>
      ) : (
        <button className={`${quiet} mt-3`} disabled={busy} onClick={() => setUndoing(true)}>{t("すべての変更を元に戻す", "Undo all changes")}</button>
      ))}
      <ul className="mt-3">
        {[...scan.rows].reverse().map((row) => <Result key={row.bookId} row={row} language={language} onOpen={() => onOpenBook(row.bookId)} />)}
      </ul>
    </section>
  );
}

function Result({ row, language, onOpen }: { row: ScanRow; language: Language; onOpen: () => void }) {
  const t = translate(language);
  return (
    <li className="border-b border-white/10 py-3">
      <button lang="ja" className="break-words text-left text-amber-200 hover:underline" onClick={onOpen}>{row.title}</button>
      {row.unsure && <span className="ml-2 rounded border border-amber-300/40 px-1.5 py-0.5 text-xs text-amber-200">{t("AIに自信なし", "AI was unsure")}</span>}
      {row.undone && <span className="ml-2 text-xs text-stone-400">{t("元に戻しました", "undone")}</span>}
      {row.error ? <p className="mt-1 whitespace-pre-wrap break-words text-red-300">{row.error}</p>
        : row.changes.length === 0 ? <p className="mt-1 text-xs text-stone-400">{t("変更なし", "No changes")}</p>
        : <ul className={`mt-1 text-xs text-stone-300 ${row.undone ? "line-through opacity-60" : ""}`}>{row.changes.map((change) => (
          <li key={change.field} className="break-words"><span className="text-stone-400">{fieldNames[change.field][language === "ja" ? 0 : 1]}: </span><span lang="ja">{change.before || t("なし", "none")} → {change.after}</span></li>
        ))}</ul>}
    </li>
  );
}
