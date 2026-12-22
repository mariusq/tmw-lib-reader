import { invoke } from "@tauri-apps/api/core";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAiChoice } from "../lib/useAiChoice";
import { AiChoicePicker } from "./AiChoice";
import { HistoryButtons } from "./HistoryButtons";
import { AiMetadata, type CurrentMetadata, type SuggestedMetadata } from "./AiMetadata";

type Word = { word: string; reading: string; domains: string[]; count: number; forms: string[]; checkReading: boolean };
type Genre = { id: number; name: string; reason: string; addedByAi: boolean };
export type Report = {
  id: number;
  kind: "quick" | "full";
  tool: string;
  model: string;
  effort: string;
  createdAt: number;
  outdated: boolean;
  genres: Genre[];
  definitions: Record<string, Record<string, string>>;
  report: {
    difficulty: number;
    difficultyNote: string;
    domains: string[];
    words: Word[];
    names: { name: string; reading: string; role: string; spoiler: string; count: number }[];
    characters: number;
    distinctWords: number;
    averageSentence: number;
    leftOut: number;
    pageImages?: number;
    format?: "manga" | "book" | null;
    metadata?: SuggestedMetadata | null;
  };
};
type Job = { bookId: number; action: "quick" | "full"; startedAt: number };
export type Progress = { steps: { seconds: number; text: string }[]; characters: number; words: number; quietSeconds: number };
type JobStatus = { running: Job | null; progress?: Progress | null; failed: { bookId: number; message: string } | null; used?: Tokens | null };
export type Tokens = { total: number; input: number | null; output: number | null };
type Tab = "overview" | "words" | "names" | "history";
/** Where the open report page is, so Back can return to it. */
export type ReportPlace = { tab: string; domain?: string; reportId?: number };

const GENERAL = "General";
const languageKey = "tmw-ai-definition-language";
const languages: Record<string, string> = { en: "English", ja: "Japanese (monolingual)", no: "Norwegian" };
const kindName = { quick: "Quick report", full: "Full report" };
const quiet = "rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-50";
const chip = "rounded-md border px-2.5 py-1 text-sm hover:bg-white/5";
const describe = (report: Report) =>
  [
    kindName[report.kind],
    new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(report.createdAt * 1000),
    `${report.tool === "claude" ? "Claude" : "ChatGPT"}, ${report.model || "default model"}${report.effort ? `, ${report.effort} effort` : ""}`,
  ].join(" · ");

const basis = (pages: number) => `Estimated from the first ${pages === 1 ? "page" : `${pages} pages`}, because this book consists of images.`;

/** Follows the one AI job the app allows, also after this view was closed and reopened. */
function useAiJob(bookId: number, onFinished: () => void) {
  const [running, setRunning] = useState<Job | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [used, setUsed] = useState<Tokens | null>(null);
  const wasRunning = useRef(false);
  const check = useCallback(async () => {
    const status = await invoke<JobStatus | null>("ai_job_status", { bookId });
    // The app hands the count out once and does not save it.
    if (status?.used) setUsed(status.used);
    const job = status?.running ?? null;
    setRunning(job);
    setProgress(status?.progress ?? null);
    if (job) setSeconds(Math.max(0, Math.round(Date.now() / 1000 - job.startedAt)));
    if (!job && status?.failed?.bookId === bookId) setError(status.failed.message);
    if (wasRunning.current && !job) onFinished();
    wasRunning.current = !!job;
  }, [bookId, onFinished]);
  useEffect(() => {
    const poll = () => void check().catch((reason) => setError(String(reason)));
    poll();
    const timer = window.setInterval(poll, 1_000);
    return () => window.clearInterval(timer);
  }, [check]);
  const start = async (command: string, options: Record<string, unknown>, action: Job["action"]) => {
    setError("");
    setUsed(null);
    setProgress(null);
    setSeconds(0);
    setRunning({ bookId, action, startedAt: Date.now() / 1000 });
    wasRunning.current = true;
    try {
      await invoke(command, options);
    } catch (reason) {
      if (String(reason) !== "Cancelled.") setError(String(reason));
    }
    await check().catch(() => undefined);
  };
  return { running, progress, seconds, error, setError, used, start };
}

// eslint-disable-next-line react-refresh/only-export-components
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function JobProgress({ job, progress, bookId, seconds }: { job: Job; progress: Progress | null; bookId: number; seconds: number }) {
  return (
    <div className="mt-3 rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-sm">
      <div role="status" className="flex flex-wrap items-center gap-3">
        <span>
          {kindName[job.action]} {job.bookId === bookId ? "in progress" : "in progress for another book"} · {clock(seconds)}
        </span>
        <button className="text-amber-200 underline" onClick={() => void invoke("cancel_ai_job")}>
          Cancel
        </button>
      </div>
      {!!progress?.steps.length && (
        <>
          <ol aria-label="Progress" className="mt-3 grid gap-1 text-stone-300">
            {progress.steps.map((step, index) => (
              <li key={index} className="flex gap-3"><span className="w-10 shrink-0 text-right tabular-nums text-stone-400">{clock(step.seconds)}</span><span>{step.text}</span></li>
            ))}
          </ol>
          {progress.characters > 0 && (
            <p className="mt-2 tabular-nums">Received so far: {progress.characters.toLocaleString("en")} characters{progress.words > 0 && `, ${progress.words} words of vocabulary`}</p>
          )}
          <p className="mt-2 text-xs text-stone-400">
            {progress.quietSeconds < 30
              ? `Still running. Last activity ${progress.quietSeconds} s ago.`
              : `Still running, but quiet for ${clock(progress.quietSeconds)}. Long pauses are normal while the AI thinks. It is stopped after 20 minutes.`}
          </p>
        </>
      )}
    </div>
  );
}

function TokensUsed({ used }: { used: Tokens }) {
  const count = (value: number) => value.toLocaleString("en");
  return (
    <p role="status" className="mt-3 text-sm text-stone-300">
      This report used {count(used.total)} tokens{used.input !== null && used.output !== null && ` (${count(used.input)} read, ${count(used.output)} written)`}.
    </p>
  );
}

/** The AI part of Book Details: a short summary, the analyze controls and the report page. */
export function AiReportSection({ bookId, title, metadata, onChanged, onGenre, place, onPlace }: {
  bookId: number;
  title: string;
  metadata?: CurrentMetadata;
  onChanged: () => void;
  onGenre?: (id: number) => void;
  place?: ReportPlace | null;
  onPlace?: (place: ReportPlace | null) => void;
}) {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [ownPlace, setOwnPlace] = useState<ReportPlace | null>(null);
  const page = onPlace ? place : ownPlace;
  const setPage = onPlace ?? setOwnPlace;
  const [analyzing, setAnalyzing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const reload = useCallback(async () => {
    try {
      setReports((await invoke<Report[] | null>("list_ai_reports", { bookId })) ?? []);
    } catch (reason) {
      setLoadError(String(reason));
    }
  }, [bookId]);
  useEffect(() => {
    // Initial synchronization with the saved reports.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);
  const finished = useCallback(() => {
    void reload();
    onChanged();
  }, [reload, onChanged]);
  const job = useAiJob(bookId, finished);
  const shown = reports?.[0];
  const change = async (command: string, reportId: number) => {
    try {
      await invoke(command, { reportId });
      finished();
    } catch (reason) {
      job.setError(String(reason));
    }
  };
  const error = loadError || job.error;
  return (
    <section className="mt-7 border-t border-white/10 pt-5" aria-label="AI report">
      <h2 className="font-semibold">AI report</h2>
      {shown ? (
        <>
          <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-3xl font-semibold text-amber-200">
              {shown.report.difficulty} <span className="text-sm font-normal text-stone-400">of 10 difficulty</span>
            </span>
            <Format format={shown.report.format} />
          </p>
          <p className="mt-1 text-sm text-stone-300">{shown.report.difficultyNote}</p>
          {!!shown.report.pageImages && <p className="mt-1 text-xs text-amber-200">{basis(shown.report.pageImages)}</p>}
          <h3 className="mt-4 text-sm text-stone-400">Genres</h3>
          <Genres report={shown} onGenre={onGenre} />
          <h3 className="mt-4 text-sm text-stone-400">Vocabulary domains</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {shown.report.domains.map((domain) => (
              <button key={domain} className={`${chip} border-amber-300/40 text-amber-200`} onClick={() => setPage({ tab: "words", domain })}>
                {domain}
              </button>
            ))}
          </div>
          <p className="mt-3 text-xs text-stone-400">{describe(shown)}</p>
          {shown.outdated && <p className="mt-1 text-xs text-amber-200">The EPUB has changed since this report was made.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="primary" onClick={() => setPage({ tab: "overview" })}>Open report</button>
            <button className={quiet} onClick={() => setPage({ tab: "history" })}>History ({reports.length})</button>
          </div>
          {metadata && (
            <AiMetadata key={shown.id} bookId={bookId} reportId={shown.id} suggested={shown.report.metadata ?? null} current={metadata} busy={!!job.running} onChanged={onChanged} onError={job.setError} />
          )}
        </>
      ) : (
        <p className="mt-2 text-sm text-stone-400">{reports ? "No report for this book yet." : "Loading…"}</p>
      )}
      {job.used && !job.running && <TokensUsed used={job.used} />}
      {job.running ? (
        <JobProgress job={job.running} progress={job.progress} bookId={bookId} seconds={job.seconds} />
      ) : analyzing ? (
        <Analyze onError={job.setError} onStart={(kind, choice) => {
          setAnalyzing(false);
          void job.start("analyze_book", { bookId, kind, ...choice }, kind);
        }} />
      ) : (
        reports && <button className={`${quiet} mt-3`} onClick={() => setAnalyzing(true)}>{shown ? "Analyze again" : "Analyze with AI"}</button>
      )}
      {error && !page && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-sm text-red-300">{error}</p>}
      {page && reports && (
        <ReportPage
          bookId={bookId}
          title={title}
          reports={reports}
          place={page}
          onPlace={setPage}
          job={job}
          onClose={() => setPage(null)}
          onGenre={onGenre}
          onMoveToTop={(id) => change("move_ai_report_to_top", id)}
          onDelete={(id) => change("delete_ai_report", id)}
        />
      )}
    </section>
  );
}

function Format({ format }: { format?: "manga" | "book" | null }) {
  return format ? <span className="rounded border border-white/20 px-2 py-0.5 align-middle text-sm font-normal text-stone-200">{format === "manga" ? "Manga" : "Book"}</span> : null;
}

function Genres({ report, onGenre }: { report: Report; onGenre?: (id: number) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {report.genres.map((genre) => (
        <button key={genre.id} className={`${chip} border-white/25 text-stone-200`} title={genre.reason} onClick={() => onGenre?.(genre.id)}>
          {genre.name}
        </button>
      ))}
    </div>
  );
}

type SavedChoice = { language: string; tool: string; model: string; effort: string };

function Analyze({ onStart, onError }: { onStart: (kind: "quick" | "full", choice: SavedChoice) => void; onError: (message: string) => void }) {
  const choice = useAiChoice(onError);
  const [language, setLanguage] = useState(() => {
    const saved = localStorage.getItem(languageKey) ?? "";
    return saved in languages ? saved : "en";
  });
  const start = (kind: "quick" | "full") => onStart(kind, { language, tool: choice.toolId, model: choice.model, effort: choice.effort });
  return (
    <div className="mt-4 text-sm">
      <AiChoicePicker choice={choice} language="en" disabled={false} />
      <label className="mt-4 block sm:max-w-xs">Definition language (Full report)
        <select className="control mt-1" value={language} onChange={(event) => { setLanguage(event.target.value); localStorage.setItem(languageKey, event.target.value); }}>
          {Object.entries(languages).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {choice.tool && !choice.tool.installed && <p className="mt-3 text-amber-200">Set up {choice.tool.label} under Settings → AI first.</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button className="primary disabled:opacity-50" disabled={!choice.tool?.installed} onClick={() => start("quick")}>Quick report</button>
        <button className="primary disabled:opacity-50" disabled={!choice.tool?.installed} onClick={() => start("full")}>Full report</button>
      </div>
      <p className="mt-3 text-xs text-stone-400">
        Both also suggest a clean title, author, series and volume, using the file name and the titles of related books. Quick sends a few excerpts, for choosing a book. Full sends the whole text, for preparing to read it, adds vocabulary with definitions, and takes several minutes. For manga and other image books, Quick sends the first 3 pages as images; Full is not available. Both use your {choice.tool?.label ?? "AI"} plan.
      </p>
    </div>
  );
}

function ReportPage({ bookId, title, reports, place, onPlace, job, onClose, onGenre, onMoveToTop, onDelete }: {
  bookId: number;
  title: string;
  reports: Report[];
  place: ReportPlace;
  onPlace: (place: ReportPlace) => void;
  job: ReturnType<typeof useAiJob>;
  onClose: () => void;
  onGenre?: (id: number) => void;
  onMoveToTop: (id: number) => void;
  onDelete: (id: number) => void;
}) {
  const tab = place.tab as Tab;
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const viewed = reports.find((report) => report.id === place.reportId) ?? reports[0];
  useEffect(() => dialog.current?.focus(), []);
  useEffect(() => {
    // Runs before Book Details, which ignores an Escape that is already handled.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const tabs: [Tab, string][] = [["overview", "Overview"], ["words", "Vocabulary"], ["names", "Names"], ["history", `History (${reports.length})`]];
  return (
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`AI report: ${title}`} className="fixed inset-0 z-30 overflow-y-auto bg-stone-950 outline-none">
      <div className="mx-auto max-w-6xl p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">{title}</h1>
            {viewed && (
              <p className="mt-1 text-sm text-stone-400">
                {describe(viewed)}
                {viewed !== reports[0] && " · older report, not the one shown for this book"}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3"><HistoryButtons /><button className={quiet} onClick={onClose}>Back to Book Details</button></div>
        </div>
        <div className="mt-6 flex flex-wrap gap-2 border-b border-white/10 pb-3" role="tablist">
          {tabs.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`rounded-lg px-3 py-2 text-sm ${tab === id ? "bg-amber-400/15 text-amber-200" : "text-stone-300 hover:bg-white/5"}`} onClick={() => onPlace({ ...place, tab: id })}>
              {label}
            </button>
          ))}
        </div>
        {job.running && <JobProgress job={job.running} progress={job.progress} bookId={bookId} seconds={job.seconds} />}
        {job.error && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-sm text-red-300">{job.error}</p>}
        <div className="mt-6">
          {!viewed ? (
            <p className="text-stone-400">No reports for this book.</p>
          ) : tab === "overview" ? (
            <Overview report={viewed} onGenre={onGenre} />
          ) : tab === "history" ? (
            <ul>
              {reports.map((report, index) => (
                <li key={report.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 py-3">
                  <div>
                    <p>{describe(report)}{index === 0 && <span className="ml-2 text-sm text-amber-200">Shown</span>}</p>
                    <p className="text-sm text-stone-400">Difficulty {report.report.difficulty} of 10{report.outdated && " · the EPUB has changed since"}</p>
                  </div>
                  {deletingId === report.id ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>Delete this report and its definitions?</span>
                      <button className="rounded-lg border border-red-400/60 px-3 py-2 text-red-300 hover:bg-red-500/10" onClick={() => { setDeletingId(null); onDelete(report.id); }}>Delete report</button>
                      <button className={quiet} onClick={() => setDeletingId(null)}>Keep</button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <button className={quiet} onClick={() => onPlace({ tab: "overview", reportId: report.id })}>View</button>
                      {index > 0 && <button className={quiet} onClick={() => onMoveToTop(report.id)}>Move to top</button>}
                      <button className={quiet} onClick={() => setDeletingId(report.id)}>Delete</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : viewed.report.pageImages ? (
            <p className="text-stone-400">This book consists of images, so there is no vocabulary or name list.</p>
          ) : viewed.kind === "quick" ? (
            <p className="text-stone-400">This is a Quick report, so it has no vocabulary or names. Run a Full report to add them.</p>
          ) : tab === "words" ? (
            <Vocabulary key={viewed.id} bookId={bookId} report={viewed} initialDomain={place.domain} job={job} />
          ) : (
            <Names report={viewed} />
          )}
        </div>
      </div>
    </div>
  );
}

function Overview({ report: { report, genres }, onGenre }: { report: Report; onGenre?: (id: number) => void }) {
  const facts: [string, string][] = [
    ["Characters", report.characters.toLocaleString("en")],
    ["Different words", report.distinctWords.toLocaleString("en")],
    ["Average sentence", `${report.averageSentence} characters`],
  ];
  return (
    <div className="grid gap-8 md:grid-cols-2">
      <div>
        <h2 className="font-semibold">Difficulty</h2>
        <p className="mt-2 text-4xl font-semibold text-amber-200">{report.difficulty} <span className="text-base font-normal text-stone-400">of 10</span> <Format format={report.format} /></p>
        <p className="mt-3 text-stone-300">{report.difficultyNote}</p>
        {report.pageImages ? <p className="mt-3 text-sm text-amber-200">{basis(report.pageImages)}</p> : (
          <>
            <h2 className="mt-8 font-semibold">Text facts</h2>
            <dl className="mt-2 text-sm">
              {facts.map(([label, value]) => (
                <div key={label} className="flex justify-between border-b border-white/10 py-2"><dt className="text-stone-400">{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          </>
        )}
        {report.leftOut > 0 && <p className="mt-3 text-xs text-stone-400">{report.leftOut} AI suggestions were left out because they do not occur in the book.</p>}
      </div>
      <div>
        <h2 className="font-semibold">Genres</h2>
        <ul className="mt-2">
          {genres.map((genre) => (
            <li key={genre.id} className="border-b border-white/10 py-3 text-sm">
              <button className={`${chip} border-white/25 text-stone-200`} onClick={() => onGenre?.(genre.id)}>{genre.name}</button>
              {genre.addedByAi && <span className="ml-2 text-xs text-stone-400">added by AI</span>}
              <p className="mt-2 text-stone-300">{genre.reason}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Vocabulary({ bookId, report, initialDomain, job }: { bookId: number; report: Report; initialDomain?: string; job: ReturnType<typeof useAiJob> }) {
  const words = report.report.words;
  const [domain, setDomain] = useState(initialDomain && report.report.domains.includes(initialDomain) ? initialDomain : "");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("count");
  const [language, setLanguage] = useState(Object.keys(report.definitions)[0] ?? "");
  const [open, setOpen] = useState<{ word: string; sentences: string[] | null } | null>(null);
  const definitions = report.definitions[language];
  const domains = [...report.report.domains, GENERAL]
    .map((name) => ({ name, size: words.filter((word) => word.domains.includes(name)).length }))
    .filter((item) => item.size > 0);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return words
      .filter((word) => (!domain || word.domains.includes(domain)) && `${word.word}\n${word.reading}\n${definitions?.[word.word]?.toLowerCase() ?? ""}`.includes(query))
      .sort((a, b) => (sort === "count" ? b.count - a.count : (a.reading || a.word).localeCompare(b.reading || b.word, "ja")));
  }, [words, domain, search, sort, definitions]);
  const toggle = async (word: Word) => {
    if (open?.word === word.word) return setOpen(null);
    setOpen({ word: word.word, sentences: null });
    const show = (sentences: string[]) => setOpen((current) => (current?.word === word.word ? { word: word.word, sentences } : current));
    try {
      show(await invoke<string[]>("ai_word_sentences", { bookId, forms: word.forms }));
    } catch (reason) {
      show([]);
      job.setError(String(reason));
    }
  };
  const domainButton = (name: string, label: string, size: number) => (
    <button key={label} aria-pressed={domain === name} className={`flex justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm ${domain === name ? "bg-amber-400/15 text-amber-200" : "text-stone-300 hover:bg-white/5"}`} onClick={() => setDomain(name)}>
      <span>{label}</span><span className="text-stone-400">{size}</span>
    </button>
  );
  return (
    <div className="grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
      <div role="group" aria-label="Filter by domain" className="flex flex-row flex-wrap gap-1 md:sticky md:top-6 md:flex-col md:self-start">
        {domainButton("", "All words", words.length)}
        {domains.map(({ name, size }) => domainButton(name, name, size))}
      </div>
      <div className="min-w-0">
        <div className={`grid gap-3 text-sm ${Object.keys(report.definitions).length > 1 ? "sm:grid-cols-[minmax(0,1fr)_11rem_11rem]" : "sm:grid-cols-[minmax(0,1fr)_11rem]"}`}>
          <label>Search<input type="search" className="control mt-1" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          {Object.keys(report.definitions).length > 1 && (
            <label>Definition language
              <select className="control mt-1" value={language} onChange={(event) => setLanguage(event.target.value)}>
                {Object.keys(report.definitions).map((id) => <option key={id} value={id}>{languages[id] ?? id}</option>)}
              </select>
            </label>
          )}
          <label>Sort
            <select className="control mt-1" value={sort} onChange={(event) => setSort(event.target.value)}>
              <option value="count">Most used</option>
              <option value="reading">Reading (あ–ん)</option>
            </select>
          </label>
        </div>
        {!definitions && <p className="mt-4 text-sm text-stone-400">This report was made without definitions. Run a new Full report to get them.</p>}
        <p role="status" className="mt-4 text-sm text-stone-400">{rows.length} {rows.length === 1 ? "word" : "words"}</p>
        <div className="overflow-x-auto">
          <table className="mt-1 w-full text-left text-sm">
            <thead className="text-stone-400"><tr><th className="py-2 pr-4 font-medium">Word</th><th className="py-2 pr-4 font-medium">Reading</th>{definitions && <th className="py-2 pr-4 font-medium">Definition</th>}<th className="py-2 text-right font-medium">Times</th></tr></thead>
            <tbody>
              {rows.map((word) => (
                <Fragment key={word.word}>
                  <tr className="border-t border-white/10 align-top">
                    <td className="py-2 pr-4"><button lang="ja" className="whitespace-nowrap text-base text-amber-200 underline decoration-dotted underline-offset-4" aria-expanded={open?.word === word.word} onClick={() => void toggle(word)}>{word.word}</button></td>
                    <td className="py-2 pr-4" lang="ja">{word.reading || <span lang="en" className="text-stone-400">Unknown</span>}{word.checkReading && <span lang="en" className="ml-2 text-xs text-amber-200" title="Differs from the book's furigana or your dictionaries">check reading</span>}</td>
                    {definitions && <td className="py-2 pr-4" lang={language}>{definitions[word.word] ?? <span lang="en" className="text-stone-400">None given</span>}</td>}
                    <td className="py-2 text-right tabular-nums">{word.count}</td>
                  </tr>
                  {open?.word === word.word && (
                    <tr><td colSpan={4} className="pb-3 pl-4 text-stone-300">
                      {!open.sentences ? "Finding sentences…" : open.sentences.length === 0 ? "No sentences found." : (
                        <ul lang="ja" className="grid gap-1">{open.sentences.map((sentence) => <li key={sentence}><Marked text={sentence} forms={word.forms} /></li>)}</ul>
                      )}
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Marked({ text, forms }: { text: string; forms: string[] }) {
  const form = forms.filter((item) => text.includes(item)).sort((a, b) => b.length - a.length)[0];
  if (!form) return text;
  return text.split(form).map((part, index) => <Fragment key={index}>{index > 0 && <mark className="bg-transparent font-semibold text-amber-200">{form}</mark>}{part}</Fragment>);
}

function Names({ report }: { report: Report }) {
  const [spoilers, setSpoilers] = useState(false);
  const names = report.report.names;
  if (!names.length) return <p className="text-stone-400">The AI found no names in this book.</p>;
  return (
    <>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={spoilers} onChange={(event) => setSpoilers(event.target.checked)} />Show spoilers</label>
      <div className="overflow-x-auto">
        <table className="mt-4 w-full text-left text-sm">
          <thead className="text-stone-400"><tr><th className="py-2 pr-4 font-medium">Name</th><th className="py-2 pr-4 font-medium">Reading</th><th className="py-2 pr-4 font-medium">Who or what</th><th className="py-2 text-right font-medium">Times</th></tr></thead>
          <tbody>
            {names.map((name) => (
              <tr key={name.name} className="border-t border-white/10 align-top">
                <td className="whitespace-nowrap py-2 pr-4 text-base text-amber-200" lang="ja">{name.name}</td>
                <td className="whitespace-nowrap py-2 pr-4" lang="ja">{name.reading || <span lang="en" className="text-stone-400">Unknown</span>}</td>
                <td className="py-2 pr-4">{name.role}{spoilers && name.spoiler && <p className="mt-1 text-stone-400">{name.spoiler}</p>}</td>
                <td className="py-2 text-right tabular-nums">{name.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
