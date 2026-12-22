type PageRendition = { next: () => Promise<unknown>; prev: () => Promise<unknown> };
type Position = { index: number; cfi: string; displayed: { page: number; total: number } };
export type PageLocation = { start?: Position; end?: Position };
type Recovery = {
  location: () => PageLocation | undefined;
  nextSection: (index: number) => Promise<unknown>;
  settle?: () => Promise<void>;
};
const turning = new WeakSet<PageRendition>();

type Manager = {
  isPaginated?: boolean;
  settings?: { axis?: string; direction?: string };
  layout?: { delta?: number };
  container?: { scrollLeft: number };
};
/** Screens with a fractional pixel ratio round every scroll. The error grows with each page until
 * epub.js believes the last page of a file does not fit, and skips its text. */
function alignPage(view: PageRendition) {
  const { isPaginated, settings, layout, container } = (view as { manager?: Manager }).manager ?? {};
  const width = layout?.delta;
  if (!isPaginated || settings?.axis !== "horizontal" || settings.direction === "rtl" || !width || !container) return;
  const exact = Math.round(container.scrollLeft / width) * width;
  if (container.scrollLeft === exact || Math.abs(container.scrollLeft - exact) > 2) return;
  container.scrollLeft = exact;
  // This place cannot be shown exactly; a little before it still leaves room for the last page.
  if (container.scrollLeft > exact) container.scrollLeft = exact - 1;
}

async function settlePage() {
  // reportLocation schedules its relocation event on the next animation frame.
  // Wait for that frame and the browser's layout before examining live pagination.
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function samePosition(before: PageLocation, after: PageLocation) {
  // In vertical text epub.js counts one page further at the end of a file without moving.
  const atLast = !!before.start && before.start.displayed.total > 0 && before.start.displayed.page >= before.start.displayed.total;
  return (
    before.start?.cfi === after.start?.cfi &&
    before.end?.cfi === after.end?.cfi &&
    before.start?.index === after.start?.index &&
    before.end?.index === after.end?.index &&
    (atLast || (before.start?.displayed.page === after.start?.displayed.page &&
      before.end?.displayed.page === after.end?.displayed.page))
  );
}

export async function turnReaderPage(
  view: PageRendition,
  direction: "next" | "previous",
  recovery?: Recovery,
) {
  if (turning.has(view)) return;
  turning.add(view);
  try {
    const before = recovery?.location();
    alignPage(view);
    if (direction === "next") await view.next();
    else await view.prev();
    if (!recovery || direction !== "next" || !before?.start || !before.end) return;
    await (recovery.settle ?? settlePage)();
    const after = recovery.location();
    if (!after?.start || !after.end || !samePosition(before, after)) return;
    // RTL scrolling can clamp at a spine boundary without switching sections.
    // Recover only at a confirmed last page, never from an interior no-op.
    const { page, total } = after.end.displayed;
    if (Number.isFinite(page) && Number.isFinite(total) && total > 0 && page >= total) {
      await recovery.nextSection(after.end.index);
    }
  } finally {
    turning.delete(view);
  }
}
