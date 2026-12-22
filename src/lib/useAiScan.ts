import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Progress, Tokens } from "../components/AiReport";

export type ScanChange = { field: "title" | "creator" | "seriesName" | "volumeLabel"; before: string; after: string };
export type ScanRow = { bookId: number; title: string; changes: ScanChange[]; unsure: boolean; error: string | null; undone: boolean };
export type Scan = {
  active: boolean;
  target: number;
  done: number;
  failed: number;
  startedAt: number;
  endedAt: number | null;
  stopping: boolean;
  problem: string | null;
  tokens: Tokens | null;
  rows: ScanRow[];
};
export type ScanStatus = { remaining: number | null; current: { title: string; progress: Progress }[]; scan: Scan | null };

/** Follows the AI scan, which runs in the background whether or not its page is open. */
export function useAiScan({ details, onBook, onError }: { details: boolean; onBook?: () => void; onError?: (message: string) => void }) {
  const [status, setStatus] = useState<ScanStatus | null>(null);
  // When the status arrived, in seconds, for elapsed and remaining time.
  const [now, setNow] = useState(0);
  const callbacks = useRef({ onBook, onError });
  useEffect(() => { callbacks.current = { onBook, onError }; });
  const seen = useRef("");
  const refresh = useCallback(async () => {
    try {
      const next = await invoke<ScanStatus | null>("ai_scan_status", { details });
      setStatus(next);
      setNow(Math.floor(Date.now() / 1000));
      const scan = next?.scan;
      const step = scan ? `${scan.startedAt}:${scan.done}` : "";
      if (scan?.done && step !== seen.current) callbacks.current.onBook?.();
      seen.current = step;
    } catch (reason) {
      callbacks.current.onError?.(String(reason));
    }
  }, [details]);
  useEffect(() => {
    // Initial synchronization with a scan that may already be running.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = window.setInterval(() => void refresh(), details ? 1_000 : 3_000);
    return () => window.clearInterval(timer);
  }, [refresh, details]);
  return { status, now, refresh };
}
