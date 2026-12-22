import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

type Copy = { bookId: number; title: string; author: string; path: string; size: number; used: boolean };
type Group = { kept: Copy[]; extra: Copy[] };
export type CopyStatus = {
  phase: "" | "ready" | "deleting" | "deleted";
  done: number;
  total: number;
  analyzed: number;
  books: number;
  extra: number;
  bytes: number;
  doubtful: number;
  deleted: number;
  deletedBytes: number;
  failed: { path: string; message: string }[];
  problem: string | null;
};
const PAGE = 50;
const quiet = "rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-50";
const danger = "rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-50";
const number = (value: number) => value.toLocaleString("en");
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(1)} MB`);

/** Finds copies among books the AI has analyzed, and moves the extra ones to the Recycle Bin after asking. */
export function ExtraCopies({ language, onChanged }: { language: "ja" | "en"; onChanged: () => void }) {
  const t = (ja: string, en: string) => (language === "ja" ? ja : en);
  const books = (count: number) => t(`${number(count)} 冊`, `${number(count)} ${count === 1 ? "book" : "books"}`);
  const copies = (count: number) => t(`余分なコピー ${number(count)} 件`, `${number(count)} extra ${count === 1 ? "copy" : "copies"}`);
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; });
  const phase = status?.phase ?? "";
  const working = phase === "deleting";
  const previous = useRef("");

  const refresh = useCallback(async () => {
    try {
      const next = await invoke<CopyStatus | null>("extra_copies_status");
      if (!next) return;
      if (next.phase !== previous.current || next.phase === "ready") {
        if (next.phase === "ready") setGroups((await invoke<Group[] | null>("list_extra_copies", { offset: 0, limit: PAGE })) ?? []);
        if (next.phase === "deleted" && previous.current === "deleting") changed.current();
        previous.current = next.phase;
      }
      setStatus(next);
    } catch (reason) {
      setError(String(reason));
    }
  }, []);
  useEffect(() => {
    // Initial synchronization with a deletion that may already be running.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void refresh(), 1_000);
    return () => window.clearInterval(timer);
  }, [working, refresh]);

  const run = async (command: string, options?: Record<string, unknown>) => {
    setError("");
    setConfirming(false);
    try {
      await invoke(command, options);
    } catch (reason) {
      setError(String(reason));
    }
    await refresh();
  };
  const more = async () => {
    try {
      const next = await invoke<Group[]>("list_extra_copies", { offset: groups.length, limit: PAGE });
      setGroups([...groups, ...next]);
    } catch (reason) {
      setError(String(reason));
    }
  };
  const find = (label: string, style: string) => <button className={style} onClick={() => void run("find_extra_copies")}>{label}</button>;

  return (
    <section className="rounded-xl border border-white/10 bg-stone-900/60 p-5 text-sm" aria-label={t("余分なコピーの削除", "Delete extra copies")}>
      <h3 className="text-base font-semibold">{t("余分なコピーの削除", "Delete extra copies")}</h3>
      <p className="mt-2 text-stone-400">
        {t("AIで分析した本のうち、タイトル・著者・シリーズ・巻がすべて同じ本を探します。最も大きいファイルを残します。先に「ライブラリ → AIスキャン」で両方のコピーを分析してください。", "Finds books the AI has analyzed that have the same title, author, series and volume. The largest file is kept. Both copies must be analyzed first, for example with Library → AI scan.")}
      </p>
      {(error || status?.problem) && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-red-300">{error || status?.problem}</p>}

      {!status || phase === "" ? <div className="mt-4">{find(t("重複を探す", "Find duplicates"), "primary")}<p className="mt-2 text-xs text-stone-400">{t("まだ何も削除しません。", "This deletes nothing yet.")}</p></div> : null}

      {working && status && (
        <div className="mt-4">
          <p role="status">{t("余分なコピーを削除中", "Deleting extra copies")}: {number(status.done)} / {number(status.total)}</p>
          <div role="progressbar" aria-label={t("進行状況", "Progress")} aria-valuemin={0} aria-valuemax={status.total} aria-valuenow={status.done} className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-amber-400" style={{ width: `${status.total ? (status.done / status.total) * 100 : 0}%` }} />
          </div>
          <button className={`${quiet} mt-3`} onClick={() => void run("cancel_extra_copies")}>{t("停止", "Stop")}</button>
        </div>
      )}

      {phase === "ready" && status && (
        <div className="mt-4">
          <p role="status" className="font-semibold text-amber-200">
            {status.extra === 0 ? t("余分なコピーはありません。", "No extra copies found.") : t(`${books(status.books)}に${copies(status.extra)}（${size(status.bytes)}）`, `${copies(status.extra)} of ${books(status.books)}, ${size(status.bytes)}`)}
          </p>
          <p className="mt-1 text-xs text-stone-400">{t(`分析済みの ${number(status.analyzed)} 冊を比較しました。`, `Compared ${number(status.analyzed)} analyzed ${status.analyzed === 1 ? "book" : "books"}.`)}</p>
          {status.doubtful > 0 && <p className="mt-1 text-xs text-stone-400">{t(`情報は同じでも、長さが大きく違うかAIに自信がない ${number(status.doubtful)} 冊は残します。`, `${number(status.doubtful)} more ${status.doubtful === 1 ? "has" : "have"} the same details, but a clearly different length or an unsure AI answer. They are kept.`)}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            {status.extra > 0 && !confirming && <button className={danger} onClick={() => setConfirming(true)}>{t(`${copies(status.extra)}を削除…`, `Delete ${copies(status.extra)}…`)}</button>}
            {!confirming && find(t("もう一度探す", "Check again"), quiet)}
          </div>
          {confirming && (
            <div role="alertdialog" aria-label={t("削除の確認", "Confirm deletion")} className="mt-2 rounded-lg border border-red-400/40 bg-red-950/40 p-4">
              <p className="font-semibold text-red-200">{t(`EPUBファイル ${number(status.extra)} 件（${size(status.bytes)}）を削除します`, `This deletes ${number(status.extra)} EPUB ${status.extra === 1 ? "file" : "files"} (${size(status.bytes)}) from your library folder`)}</p>
              <ul className="mt-2 grid list-disc gap-1 pl-5 text-stone-200">
                <li>{t("各本のコピーは必ず1冊以上残ります。", "At least one copy of every book stays.")}</li>
                <li>{t("読書データ、タグ、コレクション、自分の修正があるコピーは削除しません。", "Copies with reading data, tags, collections or your own corrections are never deleted.")}</li>
                <li>{t("ファイルはWindowsのごみ箱に移動します。空き容量を増やすには、ごみ箱を空にしてください。", "The files go to the Windows Recycle Bin. Empty it to free the space.")}</li>
              </ul>
              <div className="mt-4 flex flex-wrap gap-2">
                <button className={danger} onClick={() => void run("delete_extra_copies", { count: status.extra })}>{t("削除する", "Delete them")}</button>
                <button className={quiet} autoFocus onClick={() => setConfirming(false)}>{t("キャンセル", "Cancel")}</button>
              </div>
            </div>
          )}
          {groups.length > 0 && (
            <details className="mt-5">
              <summary className="cursor-pointer text-amber-200">{t("一覧を見る", "Show the list")}</summary>
              <ul className="mt-2">
                {groups.map((group) => (
                  <li key={group.kept[0].bookId} className="border-b border-white/10 py-3">
                    <p lang="ja" className="break-words font-medium">{group.kept[0].title}{group.kept[0].author && <span className="font-normal text-stone-400"> · {group.kept[0].author}</span>}</p>
                    {[...group.kept.map((copy) => ({ copy, keep: true })), ...group.extra.map((copy) => ({ copy, keep: false }))].map(({ copy, keep }) => (
                      <p key={copy.bookId} className="mt-1 break-all text-xs text-stone-400">
                        <span className={`mr-2 font-semibold ${keep ? "text-emerald-300" : "text-red-300"}`}>{keep ? t("残す", "Keep") : t("削除", "Delete")}</span>
                        {size(copy.size)} · <span lang="ja">{copy.path}</span>{copy.used && ` · ${t("使用中", "in use")}`}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
              {groups.length < status.books && <button className={`${quiet} mt-3`} onClick={() => void more()}>{t("さらに表示", "Show more")} ({number(groups.length)} / {number(status.books)})</button>}
            </details>
          )}
        </div>
      )}

      {phase === "deleted" && status && (
        <div className="mt-4">
          <p role="status" className="font-semibold text-amber-200">{t(`${copies(status.deleted)}をごみ箱に移動しました（${size(status.deletedBytes)}）。`, `Moved ${copies(status.deleted)} to the Recycle Bin (${size(status.deletedBytes)}).`)}</p>
          {status.failed.length > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-amber-200">{t(`${number(status.failed.length)} 件は削除しませんでした`, `${number(status.failed.length)} ${status.failed.length === 1 ? "was" : "were"} not deleted`)}</summary>
              <ul className="mt-2 grid gap-2">{status.failed.map((item) => <li key={item.path} className="break-all text-xs text-stone-400"><span className="text-red-300">{item.message}</span> <span lang="ja">{item.path}</span></li>)}</ul>
            </details>
          )}
          <div className="mt-4">{find(t("もう一度探す", "Check again"), quiet)}</div>
        </div>
      )}
    </section>
  );
}
