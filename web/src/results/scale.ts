/** Pure chart helpers: scales, ticks, seeded jitter, label placement and colour bins. */

import { seededRandom } from "../lib/seed.ts";

/** Maps a value to a pixel position, and back. */
export type Scale = ((value: number) => number) & { invert: (px: number) => number };

/** A log scale from the `lo`..`hi` domain onto the `from`..`to` pixel range. */
export function logScale(lo: number, hi: number, from: number, to: number): Scale {
  const [a, b] = [Math.log10(lo), Math.log10(hi)];
  const span = b - a || 1;
  const scale = ((value: number) => from + ((Math.log10(value) - a) / span) * (to - from)) as Scale;
  scale.invert = (px) => 10 ** (a + ((px - from) / (to - from || 1)) * span);
  return scale;
}

/** A linear scale from the `lo`..`hi` domain onto the `from`..`to` pixel range. */
export function linearScale(lo: number, hi: number, from: number, to: number): Scale {
  const span = hi - lo || 1;
  const scale = ((value: number) => from + ((value - lo) / span) * (to - from)) as Scale;
  scale.invert = (px) => lo + ((px - from) / (to - from || 1)) * span;
  return scale;
}

/** Mantissa sets for log ticks, densest first. */
const STEPS: readonly (readonly number[])[] = [[1, 2, 5], [1, 3], [1]];

/** Round log ticks (1, 2, 5 × 10ⁿ, thinning to 1 × 10ⁿ) inside `lo`..`hi`, at most `max` of them. */
export function logTicks(lo: number, hi: number, max: number): number[] {
  const first = Math.floor(Math.log10(lo));
  const last = Math.ceil(Math.log10(hi));
  let ticks: number[] = [];
  for (const steps of STEPS) {
    ticks = [];
    for (let power = first; power <= last; power += 1)
      for (const step of steps) {
        const tick = step * 10 ** power;
        if (tick >= lo && tick <= hi) ticks.push(tick);
      }
    if (ticks.length <= max) return ticks;
  }
  // Even powers of ten are too many: keep every other one.
  return ticks.filter((_, i) => i % 2 === 0);
}

/** Round linear ticks (1, 2, 5 × 10ⁿ apart) covering `lo`..`hi`, about `count` of them. */
export function linearTicks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const fits = (s: number) => (hi - lo) / s <= count + 1;
  const step = [1, 2, 5, 10].map((m) => m * power).find(fits) ?? raw;
  const ticks: number[] = [];
  for (let tick = Math.ceil(lo / step) * step; tick <= hi + 1e-9; tick += step)
    ticks.push(Math.round(tick * 1e6) / 1e6 || 0);
  return ticks;
}

/** A stable offset in `-amplitude..amplitude` for a mark, the same for the same seed. */
export function jitter(seed: string, amplitude: number): number {
  return (seededRandom(seed)() * 2 - 1) * amplitude;
}

/** The left edge of a label `width` wide, centred on `x` but kept inside `min`..`max`. */
export function placeLabel(x: number, width: number, min: number, max: number): number {
  return Math.min(Math.max(x - width / 2, min), Math.max(min, max - width));
}

/** The median of `values` (the mean of the middle two for an even count); NaN when empty. */
export function median(values: readonly number[]): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Diverging colour step for a token change in percent: −3 (much fewer) … 0 … +3 (much more). */
export function binOf(change: number): number {
  const size = Math.abs(change);
  const step = size < 10 ? 0 : size < 30 ? 1 : size < 50 ? 2 : 3;
  return Math.sign(change) * step;
}

/** The arrival delay of a mark at `x`, so marks land left to right within `spread` ms. */
export function arrivalDelay(x: number, left: number, width: number, spread: number): number {
  return Math.round(Math.min(1, Math.max(0, (x - left) / (width || 1))) * spread);
}
