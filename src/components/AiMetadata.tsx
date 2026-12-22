import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type SuggestedMetadata = {
  title: string;
  author: string;
  series: string;
  volume: string;
  type: "single" | "bundle" | "extra";
  confidence: "high" | "medium" | "low";
  note: string;
};
type Field = "title" | "creator" | "seriesName" | "volumeLabel";
type Values = Record<Field, string | null>;
/** What the book shows now, what the user corrected and what was accepted from the AI. */
export type CurrentMetadata = { effective: Values; corrected: Values; accepted: Values };

const fields: [Field, string, keyof SuggestedMetadata][] = [
  ["title", "Title", "title"],
  ["creator", "Author", "author"],
  ["seriesName", "Series", "series"],
  ["volumeLabel", "Volume", "volume"],
];
const sureness = { high: "The AI is sure", medium: "The AI is fairly sure", low: "The AI is unsure, so nothing is preselected" };
const kinds = { single: "", bundle: "Several volumes in one file. ", extra: "A short extra, not a full volume. " };

/** Before and after for one report's catalog details. Nothing changes until they are used. */
export function AiMetadata({ bookId, reportId, suggested, current, busy, onChanged, onError }: {
  bookId: number;
  reportId: number;
  suggested: SuggestedMetadata | null;
  current: CurrentMetadata;
  busy: boolean;
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const [unticked, setUnticked] = useState<Field[] | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const series = suggested?.series ?? "";
  const volume = suggested?.volume ?? "";
  useEffect(() => {
    let stale = false;
    void invoke<string[] | null>("ai_volume_conflicts", { bookId, series, volume })
      .then((titles) => { if (!stale) setConflicts(titles ?? []); })
      .catch(() => undefined);
    return () => { stale = true; };
  }, [bookId, series, volume]);
  const changes = suggested
    ? fields
        .map(([field, label, key]) => ({ field, label, before: current.effective[field] ?? "", after: suggested[key], corrected: !!current.corrected[field]?.trim() }))
        .filter(({ before, after }) => after && after !== before.trim())
    : [];
  const available = changes.filter((change) => !change.corrected).map((change) => change.field);
  const off = unticked ?? (suggested?.confidence === "low" ? available : []);
  const chosen = available.filter((field) => !off.includes(field));
  const accepted = Object.values(current.accepted).some(Boolean);
  const run = async (command: string, options: Record<string, unknown>) => {
    setSaving(true);
    try {
      await invoke(command, options);
      setUnticked(null);
      onChanged();
    } catch (reason) {
      onError(String(reason));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-5 text-sm" role="group" aria-label="Suggested details">
      <h3 className="text-stone-400">Suggested details</h3>
      {!suggested ? (
        <p className="mt-2 text-stone-400">This report was made before title, author and series suggestions were added. Analyze again to get them.</p>
      ) : changes.length === 0 ? (
        <p className="mt-2 text-stone-300">The title, author, series and volume already match what the AI suggests.</p>
      ) : (
        <>
          <ul className="mt-2">
            {changes.map(({ field, label, before, after, corrected }) => (
              <li key={field} className="border-b border-white/10 py-2">
                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1"
                    aria-label={`Use suggested ${label.toLowerCase()}`}
                    checked={chosen.includes(field)}
                    disabled={corrected || saving || busy}
                    onChange={() => setUnticked(off.includes(field) ? off.filter((item) => item !== field) : [...off, field])}
                  />
                  <span className="min-w-0 break-words">
                    <span className="block text-stone-400">{label} now: {before || "none"}</span>
                    <span className="block text-stone-100">Suggested: {after}</span>
                    {corrected && <span className="block text-xs text-amber-200">Your own correction is kept.</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {suggested && changes.length > 0 && (
        <p className="mt-2 text-xs text-stone-400">
          {kinds[suggested.type]}{sureness[suggested.confidence]}. {suggested.note}
        </p>
      )}
      {conflicts.length > 0 && (
        <p className="mt-2 text-xs text-amber-200">
          Already volume {volume} of this series: {conflicts.join(", ")}. This may be another copy or a mix-up.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {available.length > 0 && (
          <button className="primary disabled:opacity-50" disabled={!chosen.length || saving || busy} onClick={() => void run("accept_ai_metadata", { reportId, fields: chosen })}>
            Use selected
          </button>
        )}
        {accepted && (
          <button className="rounded-lg border border-white/15 px-3 py-2 hover:bg-white/5 disabled:opacity-50" disabled={saving || busy} onClick={() => void run("undo_ai_metadata", { bookId })}>
            Undo AI details
          </button>
        )}
      </div>
    </div>
  );
}
