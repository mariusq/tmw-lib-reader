import type { ReactNode } from "react";

/** One of the menus in the reader's top bar. They float, so the page is not laid out again. */
export function ReaderMenu({ label, title, children }: { label: ReactNode; title: string; children: ReactNode }) {
  return (
    <details className="reader-menu">
      <summary className="reader-control" aria-label={title} title={title}>{label}</summary>
      <div>{children}</div>
    </details>
  );
}
