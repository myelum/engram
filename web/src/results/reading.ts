/** The words the results section derives from the data: the picked model's answers and the losses. */

import { formatNumber } from "../lib/format.ts";
import type { Arms, Cell, ModelRun, SuiteId } from "../lib/rounds.ts";
import { baseline, limitOf, SUITES } from "./data.ts";

/** Ratios within this of 1 read as the same. */
const SAME = 0.05;

/** Whether engram did better than the baseline on one measure. */
export type Tone = "better" | "worse" | "same";

const share = (ratio: number) => `${Math.round(Math.abs(1 - ratio) * 100)}%`;
const rate = (cell: Cell) => cell.passed / cell.runs;
const list = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Tokens and time: less is better. */
function lower(ratio: number): Tone {
  if (ratio < 1 - SAME) return "better";
  return ratio > 1 + SAME ? "worse" : "same";
}

/** "46% less", "60% more" or "Same". */
function change(ratio: number): string {
  const tone = lower(ratio);
  if (tone === "same") return "Same";
  return `${share(ratio)} ${tone === "better" ? "less" : "more"}`;
}

/** A model button's number: tokens read with engram against the baseline, "−46%" or "+60%". */
export function delta(engram: Cell, base: Cell): { readonly text: string; readonly tone: Tone } {
  const ratio = engram.tokens / base.tokens;
  const tone = lower(ratio);
  if (tone === "same") return { text: "same", tone };
  return { text: `${tone === "better" ? "−" : "+"}${share(ratio)}`, tone };
}

/** One question about the picked model, answered. */
export type Fact = {
  readonly label: string;
  readonly big: string;
  readonly small: string;
  readonly tone: Tone;
};

/** One model on one task: its newest engram, the baseline and the run's time limit. */
export type Pick = {
  readonly engram: Cell;
  readonly base: Cell;
  readonly suite: SuiteId;
  readonly limit: number;
};

/** A median at the limit means half the runs or more were stopped there. */
const time = (cell: Cell, limit: number) =>
  cell.wallSeconds >= limit ? `${limit} s (the limit)` : `${cell.wallSeconds.toFixed(1)} s`;

/** What changed with engram: tokens read, time taken and runs passed. */
export function facts({ engram, base, suite, limit }: Pick): readonly Fact[] {
  const tokens = engram.tokens / base.tokens;
  const seconds = engram.wallSeconds / base.wallSeconds;
  const passes = rate(engram) - rate(base);
  return [
    {
      label: "Tokens read",
      big: change(tokens),
      small: `${formatNumber(engram.tokens)} instead of ${formatNumber(base.tokens)}`,
      tone: lower(tokens),
    },
    {
      label: "Time taken",
      big: change(seconds),
      small: `${time(engram, limit)} instead of ${time(base, limit)}`,
      tone: lower(seconds),
    },
    {
      label: "Runs passed",
      big: `${engram.passed} of ${engram.runs}`,
      small: `${baseline(suite).arm}: ${base.passed} of ${base.runs}`,
      tone: passes > 0 ? "better" : passes < 0 ? "worse" : "same",
    },
  ];
}

/** The facts of one model on one task, when it ran both engram and the baseline there. */
export function factsOf(model: ModelRun, suite: SuiteId): readonly Fact[] | undefined {
  const { engram, scratch } = model.suites[suite] ?? {};
  if (!engram || !scratch) return undefined;
  return facts({ engram, base: scratch, suite, limit: limitOf(suite, model.version) });
}

/** Every way the newest engram did worse than another setup on one task. */
function shortfalls(suite: SuiteId, arms: Arms): readonly string[] {
  const { engram, scratch, previous, older, handoff } = arms;
  if (!engram || !scratch) return [];
  const { than } = baseline(suite);
  const over = (cell: Cell | undefined, by: number, name: string) =>
    cell && engram.tokens > cell.tokens * by
      ? [`${share(engram.tokens / cell.tokens)} more than ${name}`]
      : [];
  const reads = [
    ...over(scratch, 1 + SAME, than),
    ...over(previous, 1.1, "1.5.0"),
    ...over(older, 1.1, "1.4.0"),
    ...over(handoff, 1.1, "with a written handoff"),
  ];
  const why = reads.length ? [`read ${list(reads)}`] : [];
  if (engram.wallSeconds > scratch.wallSeconds * 1.1)
    why.push(`${share(engram.wallSeconds / scratch.wallSeconds)} slower than ${than}`);
  const others = new Map([
    [previous, "with 1.5.0"],
    [older, "with 1.4.0"],
    [handoff, "with a written handoff"],
  ]);
  const best = [...others.keys()].reduce<Cell>(
    (top, cell) => (cell && rate(cell) > rate(top) ? cell : top),
    scratch,
  );
  if (rate(engram) < rate(best)) {
    const who = others.get(best) ?? than;
    why.push(`passed ${engram.passed} of ${engram.runs} (${who}: ${best.passed} of ${best.runs})`);
  }
  return why;
}

/** Where the current round's engram did worse, one line per task and model. */
export function losses(runs: readonly ModelRun[]): readonly string[] {
  return SUITES.flatMap(({ id, label }) =>
    runs.flatMap((model) => {
      const why = shortfalls(id, model.suites[id] ?? {});
      return why.length ? [`${model.short}, ${label.toLowerCase()}: ${why.join("; ")}.`] : [];
    }),
  );
}
