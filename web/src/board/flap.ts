/**
 * A split-flap display: an element becomes a fixed row of tiles, and new text flips each changed
 * tile forward through the drum, as a station board does. Reduced motion swaps the text at once.
 */

/** Whether the reader asked for less motion; read when a row flips, so tests need no window. */
const still = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The drum every tile turns through, in order. A blank is the resting flap. */
export const DRUM = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-:.·/";

/** At most this many flaps turn before a tile lands, so a long way round still reads as one beat. */
const MAX_STEPS = 6;
/** How long one flap takes to fall, in ms. */
const STEP_MS = 62;
/** The delay between neighbouring tiles, so a word ripples from left to right. */
const RIPPLE_MS = 22;

/** The flaps a tile shows on its way from `from` to `to`, ending on `to`. */
export function flapsBetween(from: string, to: string, max = MAX_STEPS): string[] {
  if (from === to) return [];
  const start = Math.max(0, DRUM.indexOf(from));
  const end = DRUM.indexOf(to);
  if (end < 0) return [to];
  const distance = (end - start + DRUM.length) % DRUM.length;
  const steps = Math.min(distance, max);
  return Array.from({ length: steps }, (_, i) => {
    const at = i === steps - 1 ? end : (end - (steps - 1 - i) + DRUM.length) % DRUM.length;
    return DRUM[at] ?? to;
  });
}

/** Pads or cuts `text` to the board width, upper-cased as the drum holds it. */
export function fitText(text: string, width: number): string {
  return text.toUpperCase().padEnd(width, " ").slice(0, width);
}

/** One row of tiles. */
export type Flap = {
  /** Flips to `text` after `delay` ms; resolves when the last tile has landed or a newer call replaced it. */
  readonly set: (text: string, delay?: number) => Promise<void>;
  /** Shows `text` at once, with no flip, cancelling any flip in progress. */
  readonly reset: (text: string) => void;
  /** What the row shows now, or is turning to. */
  readonly text: () => string;
};

/** Turns `el` (with `data-width`) into tiles showing its current text. */
export function flap(el: HTMLElement): Flap {
  const width = Number(el.dataset.width) || el.textContent?.length || 1;
  let shown = fitText(el.textContent ?? "", width);
  el.textContent = "";
  const tiles = [...shown].map((ch) => {
    const tile = document.createElement("span");
    tile.className = "ft";
    tile.textContent = ch;
    el.append(tile);
    return tile;
  });
  const timers = new Set<number>();
  const later = (ms: number, run: () => void) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      run();
    }, ms);
    timers.add(id);
  };
  // The promise of the flip in progress, settled early when a newer call replaces it.
  let settle: (() => void) | undefined;
  const cancel = () => {
    for (const id of timers) window.clearTimeout(id);
    timers.clear();
    settle?.();
    settle = undefined;
  };
  const write = (next: string) => {
    tiles.forEach((tile, i) => {
      tile.textContent = next[i] ?? " ";
    });
  };

  const reset = (text: string): void => {
    cancel();
    shown = fitText(text, width);
    write(shown);
  };

  const set = (text: string, delay = 0): Promise<void> => {
    const next = fitText(text, width);
    cancel();
    const from = [...tiles.map((t) => t.textContent ?? " ")];
    shown = next;
    if (still()) {
      write(next);
      return Promise.resolve();
    }
    let last = 0;
    tiles.forEach((tile, i) => {
      const flaps = flapsBetween(from[i] ?? " ", next[i] ?? " ");
      flaps.forEach((ch, step) => {
        const at = delay + i * RIPPLE_MS + step * STEP_MS;
        last = Math.max(last, at);
        later(at, () => {
          tile.textContent = ch;
          // Two names for one fall, so every flap restarts the animation.
          tile.dataset.f = tile.dataset.f === "a" ? "b" : "a";
        });
      });
    });
    return new Promise((done) => {
      settle = done;
      later(last + STEP_MS, () => {
        settle = undefined;
        done();
      });
    });
  };

  return { set, reset, text: () => shown };
}
