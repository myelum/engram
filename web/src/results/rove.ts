/**
 * Roving tabindex for the chart marks: a chart is one tab stop, and the arrow keys move
 * between its marks. A grid of `cols` columns moves in 2D; one column is a list (up and down).
 */

/** The part of a mark the keys need; DOM elements fit. */
export type Stop = { focus: () => void; setAttribute: (name: string, value: string) => void };

/** The part of a key event the keys need. */
export type KeyLike = {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  preventDefault: () => void;
};

/**
 * Where `key` takes the mark at `index`, among `count` marks in rows of `cols`; null when the key
 * means nothing here or the edge is reached, so the page can scroll. Home and End go to the row's
 * ends (the list's, with one column); with Ctrl, to the first and last mark.
 */
export function nextIndex(
  key: string,
  index: number,
  count: number,
  cols: number,
  whole = false,
): number | null {
  const last = count - 1;
  const column = index % cols;
  const rowStart = index - column;
  const target: Record<string, number | null> = {
    ArrowRight: cols > 1 && column < cols - 1 ? index + 1 : null,
    ArrowLeft: cols > 1 && column > 0 ? index - 1 : null,
    ArrowDown: index + cols <= last ? index + cols : null,
    ArrowUp: index - cols >= 0 ? index - cols : null,
    Home: whole || cols === 1 ? 0 : rowStart,
    End: whole || cols === 1 ? last : Math.min(rowStart + cols - 1, last),
  };
  return target[key] ?? null;
}

/** Makes `marks[active]` the chart's one tab stop and every other mark a focus-only stop. */
export function setStop(marks: readonly Stop[], active: number): void {
  for (const [i, mark] of marks.entries()) mark.setAttribute("tabindex", i === active ? "0" : "-1");
}

/**
 * Handles a key on the mark `from`: moves the tab stop and the focus, and says so. Returns false,
 * leaving the event alone, when the key does nothing there (modified keys, edges, other keys).
 */
export function moveWithKey(
  event: KeyLike,
  marks: readonly Stop[],
  from: Stop,
  cols: number,
): boolean {
  if (event.altKey || event.metaKey || event.shiftKey) return false;
  if (event.ctrlKey && event.key !== "Home" && event.key !== "End") return false;
  const index = marks.indexOf(from);
  if (index < 0) return false;
  const to = nextIndex(event.key, index, marks.length, Math.max(1, cols), event.ctrlKey);
  if (to === null) return false;
  event.preventDefault();
  setStop(marks, to);
  marks[to]?.focus();
  return true;
}
