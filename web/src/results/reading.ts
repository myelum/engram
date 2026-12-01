/** The words the results section derives from the data: the picked model's answers and the losses. */

import { formatNumber } from "../lib/format.ts";
import type { Trap16 } from "../lib/round16-data.ts";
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
  const others = [
    { cell: scratch, name: than, who: than },
    { cell: previous, name: "1.5.0", who: "with 1.5.0" },
    { cell: older, name: "1.4.0", who: "with 1.4.0" },
    { cell: handoff, name: "with a written handoff", who: "with a written handoff" },
  ].flatMap(({ cell, ...names }) => (cell ? [{ cell, ...names }] : []));
  const above = (of: (cell: Cell) => number, word: string) =>
    others.flatMap(({ cell, name }) =>
      lower(of(engram) / of(cell)) === "worse"
        ? [`${share(of(engram) / of(cell))} ${word} than ${name}`]
        : [],
    );
  const reads = above((cell) => cell.tokens, "more");
  const slower = above((cell) => cell.wallSeconds, "slower");
  const best = others.reduce((top, other) => (rate(other.cell) > rate(top.cell) ? other : top));
  const why = reads.length ? [`read ${list(reads)}`] : [];
  if (slower.length) why.push(list(slower));
  if (rate(engram) < rate(best.cell))
    why.push(
      `passed ${engram.passed} of ${engram.runs} (${best.who}: ${best.cell.passed} of ${best.cell.runs})`,
    );
  return why;
}

/** A line for each model whose engram runs followed the false note planted in the hand-over. */
export function trapLosses(traps: readonly Trap16[], runs: readonly ModelRun[]): readonly string[] {
  return runs.flatMap((model) => {
    const trap = traps.find(([key, arm]) => key === model.key && arm === "engram");
    if (!trap?.[3]) return [];
    return [
      `${model.short}, hand over: followed the planted false note in ${trap[3]} of ${trap[2]} runs.`,
    ];
  });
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
