import { useContext } from "react";
import { HistoryContext } from "../lib/useViewHistory";

export function HistoryButtons() {
  const history = useContext(HistoryContext);
  if (!history) return null;
  const ja = history.language === "ja";
  const style = "grid size-9 place-items-center rounded-lg border border-white/15 text-lg text-stone-200 hover:bg-white/5 disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent";
  return (
    <div className="flex shrink-0 gap-1">
      <button type="button" className={style} disabled={!history.canBack} aria-label={ja ? "戻る" : "Back"} title={ja ? "戻る (Alt+←)" : "Back (Alt+←)"} onClick={history.back}><span aria-hidden="true">←</span></button>
      <button type="button" className={style} disabled={!history.canForward} aria-label={ja ? "進む" : "Forward"} title={ja ? "進む (Alt+→)" : "Forward (Alt+→)"} onClick={history.forward}><span aria-hidden="true">→</span></button>
    </div>
  );
}
