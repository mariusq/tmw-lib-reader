import { useEffect, useRef, useState } from "react";
import { options, type Typography } from "./comfort";

export function TypographyControls({ value, change }: {
  value: Typography; change: (value: Typography) => void;
}) {
  const labels = { font: "Typeface", "line-height": "Line spacing", margin: "Margins" };
  return <div className="flex flex-wrap items-center gap-3">
    {(Object.keys(labels) as (keyof Typography)[]).map(key =>
      <label key={key} className="grid gap-1 text-sm">{labels[key]}
        <select className="reader-control control" value={value[key]} onChange={event => {
          localStorage.setItem("tmw-reader-" + key, event.target.value);
          change({ ...value, [key]: event.target.value });
        }}>
          {Object.entries(options[key]).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>)}
  </div>;
}

export function PeekButton({ active, setActive }: { active: boolean; setActive: (v: boolean) => void }) {
  return <button className="reader-control" title="Hold to show furigana" aria-pressed={active}
    style={{ touchAction: "none", userSelect: "none" }}
    onPointerDown={e => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setActive(true);
    }}
    onLostPointerCapture={() => setActive(false)}
    onPointerUp={() => setActive(false)} onPointerCancel={() => setActive(false)}
    onKeyDown={e => { if (e.key === " " || e.key === "Enter") setActive(true); }}
    onKeyUp={() => setActive(false)} onBlur={() => setActive(false)}>Peek</button>;
}

export function Illustration({ src, dismiss }: { src: string; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  function scale(next: number) {
    const box = pane.current;
    if (!box) return;
    const x = (box.scrollLeft + box.clientWidth / 2) * next / zoom;
    const y = (box.scrollTop + box.clientHeight / 2) * next / zoom;
    setZoom(next);
    requestAnimationFrame(() => {
      box.scrollLeft = x - box.clientWidth / 2;
      box.scrollTop = y - box.clientHeight / 2;
    });
  }
  return <dialog ref={dialog} aria-label="Illustration" onCancel={e => { e.preventDefault(); dismiss(); }}
    style={{ margin: "auto", width: "96vw", height: "90dvh", maxWidth: "96vw", maxHeight: "90dvh", background: "#161617", color: "white", padding: 0, borderRadius: 12 }}>
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-center gap-2 p-2">
        <button className="reader-control control" disabled={zoom <= 1} aria-label="Zoom out" onClick={() => scale(zoom - 0.5)}>−</button>
        <button className="reader-control control" onClick={() => scale(1)}>Fit · {zoom * 100}%</button>
        <button className="reader-control control" disabled={zoom >= 5} aria-label="Zoom in" onClick={() => scale(zoom + 0.5)}>+</button>
        <button className="reader-control control" onClick={dismiss}>Close</button>
      </div>
      <div ref={pane} className="min-h-0 flex-1 overflow-auto" style={{ cursor: zoom > 1 ? "grab" : "auto" }}
        onPointerDown={e => {
          if (e.pointerType !== "mouse") return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX + e.currentTarget.scrollLeft, y: e.clientY + e.currentTarget.scrollTop };
        }} onPointerMove={e => {
          if (!drag.current) return;
          e.currentTarget.scrollLeft = drag.current.x - e.clientX;
          e.currentTarget.scrollTop = drag.current.y - e.clientY;
        }} onLostPointerCapture={() => { drag.current = null; }}>
        {failed ? <p role="alert">Could not display this illustration.</p> :
          <img src={src} draggable={false} alt="Book illustration" onError={() => setFailed(true)}
            style={{ maxWidth: "none", width: zoom * 100 + "%", height: zoom * 100 + "%", objectFit: "contain" }} />}
      </div>
    </div>
  </dialog>;
}
