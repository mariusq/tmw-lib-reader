import { useEffect, useState } from "react";
import { GeneratedCover } from "./GeneratedCover";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { AiReportSection, type ReportPlace } from "./AiReport";
import { HistoryButtons } from "./HistoryButtons";
import { ReadingStatus } from "./ReadingStatus";
import { EpubReader } from "../features/reader/EpubReader";

type Override = {
  title: string | null;
  creator: string | null;
  seriesName: string | null;
  volumeLabel: string | null;
  coverPath: string | null;
  notes: string | null;
};
type Details = {
  book: {
    id: number;
    filePath: string;
    parentFolderPath: string;
    fileName: string;
    fileSize: number;
    modifiedTime: number;
    discoveredTitle: string | null;
    discoveredCreator: string | null;
    discoveredLanguage: string | null;
    discoveredIdentifier: string | null;
    discoveredSeries: string | null;
    discoveredSeriesIndex: string | null;
    discoveredCoverPath: string | null;
    extractionStatus: string;
    extractionError: string | null;
  };
  effectiveTitle: string;
  effectiveCreator: string;
  effectiveSeries: string;
  effectiveVolume: string;
  effectiveCoverPath: string | null;
  overrideValues: Override;
  aiValues?: Pick<Override, "title" | "creator" | "seriesName" | "volumeLabel">;
  tags: [number, string][];
};
type FolderGroup = {
  parentFolderPath: string;
  books: {
    id: number;
    effectiveTitle: string;
    effectiveVolume: string;
    fileName: string;
    suggestedVolume: number | null;
    hasSeriesOverride: boolean;
  }[];
};
const fields: { key: keyof Override; label: string; discovered: keyof Details["book"] }[] = [
  { key: "title", label: "Title", discovered: "discoveredTitle" },
  { key: "creator", label: "Author", discovered: "discoveredCreator" },
  { key: "seriesName", label: "Series", discovered: "discoveredSeries" },
  { key: "volumeLabel", label: "Volume", discovered: "discoveredSeriesIndex" },
];
const displayDate = (seconds: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    seconds * 1000,
  );

export function BookDetailsPanel({
  bookId,
  onClose,
  onSaved,
  onGenre,
  report,
  onReport,
  confirmLeaveRef,
}: {
  bookId: number;
  report?: ReportPlace | null;
  onReport?: (place: ReportPlace | null) => void;
  /** Lets Back and Forward ask before unsaved corrections are lost. */
  confirmLeaveRef?: React.RefObject<(() => boolean) | null>;
  onClose: () => void;
  onSaved: () => void;
  onGenre?: (id: number) => void;
}) {
  const [details, setDetails] = useState<Details | null>(null);
  const [values, setValues] = useState<Override | null>(null);
  const [tagText, setTagText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [folderGroup, setFolderGroup] = useState<FolderGroup | null>(null);
  const [groupSelection, setGroupSelection] = useState<number[]>([]);
  const [collectionName, setCollectionName] = useState("");
  const [seriesName, setSeriesName] = useState("");
  const [reading, setReading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const refresh = async () => {
    const [result, group] = await Promise.all([
      invoke<Details | null>("get_book_details", { bookId }),
      invoke<FolderGroup | null>("get_folder_group", { bookId }),
    ]);
    if (!result) setError("This book is no longer in the library.");
    setDetails(result);
    setValues(result?.overrideValues ?? null);
    setTagText(result?.tags.map(([, name]) => name).join(", ") ?? "");
    setFolderGroup(group);
    setGroupSelection(group?.books.map((book) => book.id) ?? []);
    setSeriesName(result?.effectiveSeries ?? "");
  };
  useEffect(() => {
    // This is the initial Tauri detail-record synchronization for the selected book.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh().catch((reason) => setError(String(reason)));
    // `refresh` is scoped to this selected record; repeating it on every render would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);
  // AI details change what is shown, but must not discard corrections being typed.
  const aiChanged = () => {
    void invoke<Details | null>("get_book_details", { bookId })
      .then((result) => { if (result) setDetails(result); })
      .catch((reason) => setError(String(reason)));
    onSaved();
  };
  // Escape and backdrop clicks close the panel, but never silently discard unsaved corrections.
  const dirty =
    !!details &&
    !!values &&
    (JSON.stringify(values) !== JSON.stringify(details.overrideValues) ||
      tagText !== details.tags.map(([, name]) => name).join(", "));
  const mayLeave = () => !dirty || window.confirm("Discard unsaved corrections?");
  const requestClose = () => {
    if (mayLeave()) onClose();
  };
  useEffect(() => {
    if (!confirmLeaveRef) return;
    confirmLeaveRef.current = mayLeave;
    return () => {
      confirmLeaveRef.current = null;
    };
  });
  useEffect(() => {
    if (reading) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!details || !values)
    return (
      <>
        <div className="detail-backdrop" aria-hidden="true" onClick={onClose} />
        <aside className="detail-panel">
          <div className="flex items-center justify-between gap-3">
            <HistoryButtons />
            <button className="text-stone-400" onClick={onClose}>
              × Close
            </button>
          </div>
          <p className="mt-6 text-stone-400">{error ?? "Loading book details…"}</p>
        </aside>
      </>
    );
  if (reading) return <EpubReader bookId={bookId} onClose={() => { setReading(false); onSaved(); }} />;
  const aiValue = (key: keyof Override) =>
    key === "coverPath" || key === "notes" ? null : details.aiValues?.[key];
  const save = async () => {
    try {
      await invoke("save_book_overrides", { bookId, values });
      await invoke("set_book_tags", { bookId, tagNames: tagText.split(",") });
      await refresh();
      onSaved();
    } catch (reason) {
      setError(String(reason));
    }
  };
  const deleteBook = async () => {
    if (deleting || !window.confirm(`DELETE BOOK “${details.effectiveTitle}”?\n\nThis will delete the EPUB from your computer:\n${details.book.filePath}\n\nIt also removes its catalog entry, corrections, tags, collection memberships, reading progress and saved passages. Lookup history keeps its text but loses its book link. Other books and folders are untouched.\n\nA local recovery copy of the EPUB (if present) and catalog will be saved in the app-data backups/deleted-book folder. Existing phone copies are not deleted.\n\nDelete this book?`)) return;
    setDeleting(true);
    setError(null);
    try {
      const backup = await invoke<string>("delete_book", { bookId, expectedPath: details.book.filePath });
      window.alert(`Book deleted. Recovery backup: ${backup}`);
      onSaved();
      onClose();
    } catch (reason) {
      setError(String(reason));
      setDeleting(false);
    }
  };
  const reset = async (field: string) => {
    const databaseField: Record<string, string> = {
      seriesName: "series_name",
      volumeLabel: "volume_label",
      coverPath: "cover_path",
    };
    await invoke("reset_book_override", { bookId, field: databaseField[field] ?? field });
    await refresh();
    onSaved();
  };
  const chooseCover = async () => {
    const path = await invoke<string | null>("choose_cover_replacement");
    if (path) setValues({ ...values, coverPath: path });
  };
  const toggleGroupBook = (id: number) =>
    setGroupSelection((current) =>
      current.includes(id) ? current.filter((bookId) => bookId !== id) : [...current, id],
    );
  const createCollection = async () => {
    try {
      await invoke("create_collection", {
        request: { name: collectionName, bookIds: groupSelection },
      });
      setCollectionName("");
      onSaved();
    } catch (reason) {
      setError(String(reason));
    }
  };
  const applySeries = async () => {
    try {
      await invoke("assign_series", { request: { seriesName, bookIds: groupSelection } });
      await refresh();
      onSaved();
    } catch (reason) {
      setError(String(reason));
    }
  };
  return (
    <>
    <div className="detail-backdrop" aria-hidden="true" onClick={requestClose} />
    <aside className="detail-panel" aria-label="Book details">
      <div className="mb-4"><HistoryButtons /></div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-300">
            Book details
          </p>
          <h1 className="mt-1 text-xl font-semibold">{details.effectiveTitle}</h1>
        </div>
        <button
          className="rounded p-2 text-stone-400 hover:bg-white/10"
          onClick={requestClose}
          aria-label="Close details"
          title="Close (Esc)"
        >
          ×
        </button>
      </div>
      <div className="mt-5 grid grid-cols-[7rem_1fr] gap-4">
        <div className="aspect-[2/3] overflow-hidden rounded-lg bg-stone-800">
          {details.effectiveCoverPath ? (
            <img
              className="h-full w-full object-cover"
              src={convertFileSrc(details.effectiveCoverPath)}
              alt=""
            />
          ) : (
            <GeneratedCover title={details.effectiveTitle} />
          )}
        </div>
        <div className="text-sm">
          <p className="text-stone-400">Effective metadata</p>
          <p className="mt-2">{details.effectiveCreator || "Unknown author"}</p>
          <p className="mt-1 text-amber-200">
            {[details.effectiveSeries, details.effectiveVolume].filter(Boolean).join(" · ")}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="primary" onClick={() => setReading(true)}>
              Read book
            </button>
            <button
              className="rounded-xl border border-white/15 px-4 py-2 text-stone-200 hover:bg-white/5"
              onClick={() =>
                void invoke("open_book_folder", { path: details.book.parentFolderPath }).catch(
                  (reason) => setError(String(reason)),
                )
              }
            >
              Open folder
            </button>
          </div>
        </div>
      </div>
      <section className="mt-5"><ReadingStatus bookId={bookId} onChanged={onSaved} /></section>
      <AiReportSection
        bookId={bookId}
        title={details.effectiveTitle}
        metadata={{
          effective: { title: details.effectiveTitle, creator: details.effectiveCreator, seriesName: details.effectiveSeries, volumeLabel: details.effectiveVolume },
          corrected: details.overrideValues,
          accepted: details.aiValues ?? { title: null, creator: null, seriesName: null, volumeLabel: null },
        }}
        onChanged={aiChanged}
        place={report}
        onPlace={onReport}
        onGenre={(id) => {
          if (mayLeave()) onGenre?.(id);
        }}
      />
      <section className="mt-7">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Your corrections</h2>
          <button
            className="text-xs text-amber-300 underline"
            onClick={() =>
              void invoke("reset_all_book_overrides", { bookId }).then(refresh).then(onSaved)
            }
          >
            Reset all overrides
          </button>
        </div>
        {fields.map(({ key, label, discovered }) => (
          <label key={key} className="mt-3 block text-sm">
            <span className="flex justify-between text-stone-300">
              {label}
              <button
                type="button"
                className="text-xs text-amber-300 underline"
                onClick={() => void reset(key)}
              >
                Reset
              </button>
            </span>
            <input
              className="control mt-1"
              value={values[key] ?? ""}
              placeholder={aiValue(key) ? `From AI: ${aiValue(key)}` : `Discovered: ${details.book[discovered] || "—"}`}
              onChange={(e) => setValues({ ...values, [key]: e.target.value || null })}
            />
          </label>
        ))}
        <label className="mt-3 block text-sm">
          Replacement cover{" "}
          <div className="mt-1 flex gap-2">
            <input
              className="control"
              value={values.coverPath ?? ""}
              readOnly
              placeholder="Discovered cover or none"
            />
            <button
              className="rounded border border-white/15 px-3"
              onClick={() => void chooseCover()}
            >
              Choose
            </button>
            <button
              className="text-xs text-amber-300 underline"
              onClick={() => void reset("cover_path")}
            >
              Reset
            </button>
          </div>
        </label>
        <label className="mt-3 block text-sm">
          Tags{" "}
          <input
            className="control mt-1"
            value={tagText}
            onChange={(e) => setTagText(e.target.value)}
            placeholder="Comma separated"
          />
        </label>
        <label className="mt-3 block text-sm">
          Notes{" "}
          <textarea
            className="control mt-1 min-h-24"
            value={values.notes ?? ""}
            onChange={(e) => setValues({ ...values, notes: e.target.value || null })}
          />
        </label>
        <button className="primary mt-4" onClick={() => void save()}>
          Save corrections
        </button>
      </section>
      {folderGroup && (
        <section className="mt-7 border-t border-white/10 pt-5 text-sm">
          <h2 className="font-semibold">Folder group</h2>
          <p className="mt-1 break-all text-xs text-stone-400">{folderGroup.parentFolderPath}</p>
          <p className="mt-2 text-xs text-stone-500">
            Volume numbers and this grouping are suggestions only. Nothing changes until you apply
            an action below.
          </p>
          <div className="mt-3 max-h-52 overflow-auto rounded border border-white/10">
            {folderGroup.books.map((book) => (
              <label
                key={book.id}
                className="flex cursor-pointer items-center gap-2 border-b border-white/10 px-3 py-2 last:border-0"
              >
                <input
                  type="checkbox"
                  checked={groupSelection.includes(book.id)}
                  onChange={() => toggleGroupBook(book.id)}
                />
                <span className="min-w-0 flex-1 truncate">{book.effectiveTitle}</span>
                <span className="shrink-0 text-xs text-amber-200">
                  {book.effectiveVolume ||
                    (book.suggestedVolume !== null
                      ? `suggested ${book.suggestedVolume}`
                      : "natural order")}
                </span>
                {book.hasSeriesOverride && (
                  <span className="shrink-0 text-xs text-stone-500">custom series</span>
                )}
              </label>
            ))}
          </div>
          <div className="mt-4 grid gap-3">
            <div className="flex gap-2">
              <input
                className="control"
                value={collectionName}
                onChange={(event) => setCollectionName(event.target.value)}
                placeholder="New collection name"
              />
              <button
                className="rounded border border-white/15 px-3"
                disabled={!collectionName.trim() || !groupSelection.length}
                onClick={() => void createCollection()}
              >
                Create collection
              </button>
            </div>
            <div className="flex gap-2">
              <input
                className="control"
                value={seriesName}
                onChange={(event) => setSeriesName(event.target.value)}
                placeholder="Series name"
              />
              <button
                className="rounded border border-amber-300/50 px-3 text-amber-200"
                disabled={!seriesName.trim() || !groupSelection.length}
                onClick={() => void applySeries()}
              >
                Assign series
              </button>
            </div>
          </div>
        </section>
      )}
      <section className="mt-7 border-t border-white/10 pt-5 text-sm">
        <h2 className="font-semibold">EPUB-discovered data</h2>
        <dl className="mt-3 grid gap-2 text-stone-400">
          <div>Title: {details.book.discoveredTitle || "—"}</div>
          <div>Author: {details.book.discoveredCreator || "—"}</div>
          <div>Language: {details.book.discoveredLanguage || "—"}</div>
          <div>Identifier: {details.book.discoveredIdentifier || "—"}</div>
          <div>
            Extraction: {details.book.extractionStatus}
            {details.book.extractionError ? ` — ${details.book.extractionError}` : ""}
          </div>
        </dl>
      </section>
      <section className="mt-5 border-t border-white/10 pt-5 text-xs text-stone-400">
        <p className="break-all">Source: {details.book.filePath}</p>
        <p className="mt-1">
          File: {details.book.fileName} · {(details.book.fileSize / 1024 / 1024).toFixed(1)} MB
        </p>
        <p className="mt-1">Modified: {displayDate(details.book.modifiedTime)}</p>
      </section>
      {error && (
        <p role="alert" className="mt-4 text-sm text-red-300">
          {error}
        </p>
      )}
      <section className="mt-7 border-t border-red-400/30 pt-5">
        <p className="mb-3 text-sm text-stone-400">Deletes this EPUB from your computer and removes its library entry. A local recovery backup is saved first. Android marks it unavailable on the next catalog refresh; downloaded copies remain readable. Saved-passage deletions sync too.</p>
        <button className="rounded border border-red-400/60 bg-red-500/10 px-4 py-2 font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-50" disabled={deleting} onClick={() => void deleteBook()}>
          {deleting ? "Deleting…" : "DELETE BOOK"}
        </button>
      </section>
    </aside>
    </>
  );
}
