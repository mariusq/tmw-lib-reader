import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MakeAiReport from "./MakeAiReport";

type Word = { word: string; reading: string; domains: string[]; count: number; checkReading: boolean };
type Report = {
  kind: "quick" | "full";
  tool: string;
  model: string;
  createdAt: number;
  outdated: boolean;
  genres: { name: string; reason: string }[];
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
    pageImages?: number;
  };
};
type Tab = "overview" | "words" | "names";

const GENERAL = "General";
const languages: Record<string, string> = { en: "English", ja: "Japanese (monolingual)", no: "Norwegian" };
const number = (value: number) => value.toLocaleString("en");

/** The AI report made on the PC, read from this phone. A new one is made on the PC too. */
export default function AiReport({ book, onClose, onGenre, onChanged }: {
  /** `ai` is there when the phone has a report. */
  book: { ns: string; id: string; title: string; available: boolean; deleted: boolean; ai?: unknown };
  onChanged: () => void;
  onClose: () => void;
  onGenre: (name: string) => void;
}) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [domain, setDomain] = useState("");
  const page = useRef<HTMLDivElement>(null);
  const { ns, id } = book;
  const [saved, setSaved] = useState(!!book.ai);
  const [revision, setRevision] = useState(0);
  const made = useCallback(() => { setSaved(true); setRevision(value => value + 1); onChanged(); }, [onChanged]);
  useEffect(() => { page.current?.focus(); }, []);
  useEffect(() => {
    if (!saved) return;
    let disposed = false;
    void invoke<Report>("mobile_storage", { args: { action: "aiReport", ns, id } })
      .then((found) => { if (!disposed) { setReport(found); setError(""); } })
      .catch((reason) => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [ns, id, saved, revision]);
  const open = (next: Tab, chosen = "") => {
    setTab(next);
    setDomain(chosen);
    page.current?.scrollTo?.({ top: 0 });
  };
  const body = report?.report;
  return (
    <div ref={page} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`AI report: ${book.title}`} className="ai-report">
      <button className="control" onClick={onClose}>← Back</button>
      <h2 lang="ja" className="mt-3 text-lg font-semibold">{book.title}</h2>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      {saved && !report && !error && <p role="status">Loading report…</p>}
      {report && body && <>
        <p className="text-xs text-slate-400">
          {report.kind === "full" ? "Full report" : "Quick report"} · {new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(report.createdAt * 1000)} · {report.tool === "claude" ? "Claude" : "ChatGPT"}{report.model && `, ${report.model}`}
        </p>
        {report.outdated && <div className="text-xs text-amber-200">The EPUB on the PC has changed since this report was made.</div>}
        {report.kind === "full" && <div role="tablist" className="ai-tabs">
          {([["overview", "Overview"], ["words", `Words (${body.words.length})`], ["names", `Names (${body.names.length})`]] as [Tab, string][]).map(([key, label]) =>
            <button key={key} role="tab" aria-selected={tab === key} className="control" onClick={() => open(key)}>{label}</button>)}
        </div>}
        {tab === "words" ? <Words key={domain} report={report} initialDomain={domain} />
          : tab === "names" ? <Names names={body.names} />
          : <Overview report={report} onGenre={onGenre} onDomain={report.kind === "full" ? (name) => open("words", name) : undefined} />}
      </>}
      {book.available && !book.deleted && (tab === "overview" || !report) && <MakeAiReport book={book} again={!!report} onDone={made} />}
    </div>
  );
}

function Overview({ report: { report, genres }, onGenre, onDomain }: { report: Report; onGenre: (name: string) => void; onDomain?: (name: string) => void }) {
  return (
    <>
      <p className="mt-4 text-3xl font-semibold text-amber-200">{report.difficulty} <span className="text-sm font-normal text-slate-400">of 10 difficulty</span></p>
      <div className="mt-2 text-sm">{report.difficultyNote}</div>
      {!!report.pageImages && <div className="mt-2 text-xs text-amber-200">Estimated from the first {report.pageImages === 1 ? "page" : `${report.pageImages} pages`}, because this book consists of images.</div>}
      <h3 className="ai-heading">Genres</h3>
      <ul className="ai-list">
        {genres.map((genre) => <li key={genre.name}><button className="control" onClick={() => onGenre(genre.name)}>{genre.name}</button><div className="mt-2 text-sm">{genre.reason}</div></li>)}
      </ul>
      <h3 className="ai-heading">Vocabulary domains</h3>
      <div className="flex flex-wrap gap-2">
        {report.domains.map((name) => onDomain ? <button key={name} className="control" onClick={() => onDomain(name)}>{name}</button> : <span key={name} className="ai-chip">{name}</span>)}
      </div>
      {!report.pageImages && <>
        <h3 className="ai-heading">Text facts</h3>
        <dl className="ai-facts">
          <dt>Characters</dt><dd>{number(report.characters)}</dd>
          <dt>Different words</dt><dd>{number(report.distinctWords)}</dd>
          <dt>Average sentence</dt><dd>{report.averageSentence} characters</dd>
        </dl>
      </>}
    </>
  );
}

function Words({ report, initialDomain }: { report: Report; initialDomain: string }) {
  const words = report.report.words;
  const ids = Object.keys(report.definitions);
  const [domain, setDomain] = useState(initialDomain);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("count");
  const [language, setLanguage] = useState(ids[0] ?? "");
  const definitions = report.definitions[language];
  const domains = [...report.report.domains, GENERAL]
    .map((name) => ({ name, size: words.filter((word) => word.domains.includes(name)).length }))
    .filter((item) => item.size > 0);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return words
      .filter((word) => (!domain || word.domains.includes(domain)) && `${word.word}\n${word.reading}\n${definitions?.[word.word]?.toLowerCase() ?? ""}`.includes(query))
      .sort((a, b) => sort === "count" ? b.count - a.count : (a.reading || a.word).localeCompare(b.reading || b.word, "ja"));
  }, [words, domain, search, sort, definitions]);
  return (
    <>
      <div className="ai-controls">
        <label>Domain
          <select className="control bg-slate-800" value={domain} onChange={(event) => setDomain(event.target.value)}>
            <option value="">All words ({words.length})</option>
            {domains.map(({ name, size }) => <option key={name} value={name}>{name} ({size})</option>)}
          </select>
        </label>
        <label>Sort
          <select className="control bg-slate-800" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="count">Most used</option>
            <option value="reading">Reading (あ–ん)</option>
          </select>
        </label>
        {ids.length > 1 && <label>Definitions
          <select className="control bg-slate-800" value={language} onChange={(event) => setLanguage(event.target.value)}>
            {ids.map((key) => <option key={key} value={key}>{languages[key] ?? key}</option>)}
          </select>
        </label>}
      </div>
      <input type="search" aria-label="Search words" placeholder="Word, reading or definition" className="mt-3 w-full bg-slate-800 p-3" value={search} onChange={(event) => setSearch(event.target.value)} />
      <p role="status" className="text-xs text-slate-400">{rows.length} {rows.length === 1 ? "word" : "words"}</p>
      <ul className="ai-list">
        {rows.map((word) => <li key={word.word}>
          <p className="flex items-baseline gap-3"><span lang="ja" className="text-lg text-amber-200">{word.word}</span><span lang="ja">{word.reading}</span><span className="ml-auto text-xs text-slate-400">{word.count}×</span></p>
          {definitions?.[word.word] && <div lang={language} className="text-sm">{definitions[word.word]}</div>}
          {word.checkReading && <div className="text-xs text-amber-200">Check reading: it differs from the book's furigana or your dictionaries.</div>}
        </li>)}
      </ul>
    </>
  );
}

function Names({ names }: { names: Report["report"]["names"] }) {
  const [spoilers, setSpoilers] = useState(false);
  if (!names.length) return <p className="mt-4">The AI found no names in this book.</p>;
  return (
    <>
      <label className="mt-3 flex min-h-11 items-center gap-2"><input type="checkbox" checked={spoilers} onChange={(event) => setSpoilers(event.target.checked)} />Show spoilers</label>
      <ul className="ai-list">
        {names.map((name) => <li key={name.name}>
          <p className="flex items-baseline gap-3"><span lang="ja" className="text-lg text-amber-200">{name.name}</span><span lang="ja">{name.reading}</span><span className="ml-auto text-xs text-slate-400">{name.count}×</span></p>
          <div className="text-sm">{name.role}</div>
          {spoilers && name.spoiler && <p className="text-sm text-slate-400">{name.spoiler}</p>}
        </li>)}
      </ul>
    </>
  );
}
