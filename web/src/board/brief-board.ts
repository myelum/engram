/**
 * The hero's departure board: the demo brief for the next session, one row a note. The demo file
 * drives the test row, which flips from HOLDS to RE-RUN when the bytes it passed on change.
 */

import { byId, reducedMotion } from "../dom.ts";
import { type Flap, flap } from "./flap.ts";

/** A board row's three columns, by the `data-col` names in index.html. */
type Row = { readonly status: Flap; readonly item: Flap; readonly bytes: Flap };

/** What the page can tell the board. */
export type Board = {
  /** Shows the test row for a file hash: holding on the bytes it passed on, or due a rerun. */
  readonly show: (hash: string, holds: boolean) => void;
};

function rowOf(el: Element): Row {
  const col = (name: string) => flap(el.querySelector(`[data-col="${name}"]`) as HTMLElement);
  return { status: col("status"), item: col("item"), bytes: col("bytes") };
}

/** Flips every row in from blank once, top to bottom, the first time the board is seen. */
function arrive(rows: readonly Row[]): void {
  if (reducedMotion.matches) return;
  const texts = rows.map((r) => [r.status.text(), r.item.text(), r.bytes.text()] as const);
  for (const r of rows) for (const f of [r.status, r.item, r.bytes]) void f.set("", 0);
  rows.forEach((r, i) => {
    const [status, item, bytes] = texts[i] ?? ["", "", ""];
    const at = 250 + i * 260;
    void r.status.set(status, at);
    void r.item.set(item, at + 140);
    void r.bytes.set(bytes, at + 520);
  });
}

/** The board clock: hours and minutes, flipping once a minute. */
function runClock(face: Flap): void {
  const tick = () => {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    void face.set(`${hh}:${mm}`);
    window.setTimeout(tick, 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();
}

/** Builds the board from its markup; returns how to drive the test row. */
export function createBoard(): Board {
  const root = byId("board");
  const rowEls = [...root.querySelectorAll<HTMLElement>("[data-row]")];
  const rows = rowEls.map(rowOf);
  const testEl = root.querySelector('[data-row="test"]') as HTMLElement;
  const testRow = rows[rowEls.indexOf(testEl)] as Row;
  runClock(flap(byId("board-clock")));
  arrive(rows);

  let last = "";
  return {
    show: (hash, holds) => {
      const key = `${hash}:${holds}`;
      if (key === last) return;
      last = key;
      testEl.dataset.state = holds ? "ok" : "stale";
      void testRow.status.set(holds ? "Holds" : "Re-run");
      void testRow.bytes.set(hash.slice(0, 8), 160);
    },
  };
}
