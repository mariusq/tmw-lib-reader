import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { askPc } from "./phoneAi";

type Status = {
  running: { thisBook: boolean; kind: "quick" | "full"; seconds: number } | null;
  progress: { steps: { seconds: number; text: string }[]; characters: number; words: number } | null;
  failed: string | null;
};
const LANGUAGE = "tmw-ai-definition-language";
const languages: Record<string, string> = { en: "English", ja: "Japanese (monolingual)", no: "Norwegian" };
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Starts an AI report on the PC and fetches it when it is done. */
export default function MakeAiReport({ book: { ns, id }, again, onDone }: {
  book: { ns: string; id: string };
  again: boolean;
  onDone: () => void;
}) {
  const [language, setLanguage] = useState(() => {
    const saved = localStorage.getItem(LANGUAGE) ?? "";
    return saved in languages ? saved : "en";
  });
  const [status, setStatus] = useState<Status>();
  const [state, setState] = useState<"idle" | "starting" | "running" | "fetching">("idle");
  const [error, setError] = useState("");
  const cancelled = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const fetchReport = useCallback(async () => {
    setState("fetching"); setError("");
    try {
      await invoke("mobile_storage", { args: { action: "aiReportSync" } });
      if (mounted.current) { setState("idle"); onDone(); }
    } catch (reason) {
      if (mounted.current) { setState("idle"); setError(`The report is saved on the PC, but could not be fetched: ${String(reason)} Refresh from PC to get it.`); }
    }
  }, [onDone]);

  const check = useCallback(async (following: boolean) => {
    const next = await askPc<Status>(ns, { action: "reportStatus", bookId: id });
    if (!mounted.current) return;
    setStatus(next);
    if (next.running?.thisBook) { setError(""); setState("running"); }
    else if (following) {
      if (cancelled.current) setState("idle");
      else if (next.failed) { setState("idle"); setError(next.failed); }
      else await fetchReport();
    }
  }, [ns, id, fetchReport]);

  // A report that was started earlier, here or on the PC, is shown again. Offline there is nothing to show.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the state is set after the PC answered
  useEffect(() => { void check(false).catch(() => {}); }, [check]);
  useEffect(() => {
    if (state !== "running") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      timer = setTimeout(() => {
        void check(true)
          // The report goes on without the phone, so a lost connection only delays the news.
          .catch(reason => { if (mounted.current) setError(String(reason)); })
          .finally(() => { if (!stopped) poll(); });
      }, 2000);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [state, check]);

  async function start(kind: "quick" | "full") {
    setError(""); setStatus(undefined); setState("starting");
    cancelled.current = false;
    try {
      await askPc(ns, { action: "report", bookId: id, kind, language });
      if (mounted.current) setState("running");
    } catch (reason) {
      if (mounted.current) { setState("idle"); setError(String(reason)); }
    }
  }
  function cancel() {
    cancelled.current = true;
    void askPc(ns, { action: "cancelReport", bookId: id }).catch(reason => { cancelled.current = false; setError(String(reason)); });
  }

  const steps = status?.progress?.steps ?? [];
  return (
    <section aria-label="Make an AI report">
      <h3 className="ai-heading">{again ? "Make a new report" : "Make a report"}</h3>
      {error && <p role="alert" className="whitespace-pre-wrap">{error}</p>}
      {state !== "idle" ? <>
        <p role="status">{state === "starting" ? "Asking the PC…" : state === "fetching" ? "Getting the report…"
          : `${status?.running?.kind === "full" ? "Full report" : status?.running ? "Quick report" : "Report"} in progress on the PC · ${clock(status?.running?.seconds ?? 0)}`}</p>
        {state === "running" && <>
          <ol aria-label="Progress" className="text-sm">
            {steps.slice(-5).map((step, index) => <li key={index}>{clock(step.seconds)} · {step.text}</li>)}
          </ol>
          {!!status?.progress?.characters && <p className="mt-2 text-sm">Received so far: {status.progress.characters.toLocaleString("en")} characters{status.progress.words > 0 && `, ${status.progress.words} words of vocabulary`}</p>}
          <p className="mt-2 text-xs">You can close this page or the app. The report is saved on the PC and arrives with the next refresh.</p>
          <button className="control" onClick={cancel}>Cancel report</button>
        </>}
      </> : <>
        {status?.running && <p className="text-sm">The PC is busy with a report for another book.</p>}
        <label className="block text-sm">Definition language (Full report)
          <select className="mt-1 block w-full" value={language} onChange={(event) => { setLanguage(event.target.value); localStorage.setItem(LANGUAGE, event.target.value); }}>
            {Object.entries(languages).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="control primary" onClick={() => void start("quick")}>Quick report</button>
          <button className="control primary" onClick={() => void start("full")}>Full report</button>
        </div>
        <p className="mt-3 text-xs">Made on your PC with the AI tool chosen there under Settings → AI, using that plan. Quick sends a few excerpts. Full sends the whole book, adds vocabulary and takes several minutes. For manga only Quick is available.</p>
      </>}
    </section>
  );
}
