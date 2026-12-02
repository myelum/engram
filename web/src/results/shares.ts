/**
 * The arithmetic behind the comparison bars: which setups to show and how long each bar is.
 * Kept free of the DOM so it can be tested.
 */

import type { Cell, ModelRun, SuiteId } from "../lib/rounds.ts";
import { ARMS, type Arm } from "./data.ts";

/** What a bar measures; fewer is better on both. */
export type Measure = "tokens" | "time";

/** One setup of the picked model and its medians. */
export type Row = { readonly arm: Arm; readonly cell: Cell };

/** The setups of one task, newest engram first; 1.4.0 stays in the table when 1.5.0 also ran. */
export function rowsOf(model: ModelRun, suite: SuiteId): readonly Row[] {
  const arms = model.suites[suite];
  if (!arms?.engram || !arms.scratch) return [];
  return ARMS.flatMap((arm) => {
    const cell = arms[arm.id];
    return cell && arm.id !== "older" ? [{ arm, cell }] : [];
  });
}

/** A setup's median on one measure. */
export const measureOf = (cell: Cell, measure: Measure): number =>
  measure === "tokens" ? cell.tokens : cell.wallSeconds;

/** A setup's median as a multiple of the baseline's. */
export const ratioOf = (cell: Cell, base: Cell, measure: Measure): number =>
  measureOf(cell, measure) / measureOf(base, measure);

/** Smallest track length, in baselines, so a bar a little over the line still shows. */
const MIN_REACH = 1.25;

/** How far the track reaches, in baselines: the longest bar of either measure, at least `MIN_REACH`. */
export function reachOf(rows: readonly Row[], base: Cell): number {
  const ratios = rows.flatMap(({ cell }) => [
    ratioOf(cell, base, "tokens"),
    ratioOf(cell, base, "time"),
  ]);
  return Math.max(MIN_REACH, ...ratios);
}

/** A bar as shares of the track: where the baseline's line stands and how much sits either side. */
export type Bar = {
  /** Where the baseline's line is, 0..1. */
  readonly line: number;
  /** The part up to the line, or the whole bar when it stops short. */
  readonly fill: number;
  /** The part beyond the line; 0 when the setup beat the baseline. */
  readonly over: number;
};

/** The bar of a setup that is `ratio` times the baseline, on a track that reaches `reach`. */
export function barOf(ratio: number, reach: number): Bar {
  return {
    line: 1 / reach,
    fill: Math.min(ratio, 1) / reach,
    over: Math.max(ratio - 1, 0) / reach,
  };
}

/** How far a model's change sits from zero on the overview strip, 0..1 of one side. */
export const swing = (ratio: number): number => Math.min(1, Math.abs(1 - ratio));
