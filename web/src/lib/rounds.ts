/** Benchmark rounds as the results section reads them: one entry per model and round. */

import { type ReleaseModelId, releaseModelResults } from "./release-benchmark-data.ts";
import { ROWS16, TRAPS16 } from "./round16-data.ts";

/** A benchmark task; hand-over splits a bug fix between two agents. */
export type SuiteId = "resume" | "discovery" | "coding" | "relay";
/** A compared setup, relative to the newest engram a model ran. */
export type ArmId = "engram" | "previous" | "older" | "handoff" | "scratch";
/** The newest engram of a round. */
export type Version = "1.6.0" | "1.5.0";

/** One setup's medians on one task: prompt tokens, wall time and passed runs. */
export type Cell = {
  readonly tokens: number;
  readonly wallSeconds: number;
  readonly passed: number;
  readonly runs: number;
};

/** The setups a model ran on one task. */
export type Arms = Readonly<Partial<Record<ArmId, Cell>>>;

/** One model in one round. */
export type ModelRun = {
  readonly key: string;
  readonly name: string;
  readonly short: string;
  readonly version: Version;
  readonly suites: Readonly<Partial<Record<SuiteId, Arms>>>;
};

const SUITE_IDS: readonly SuiteId[] = ["resume", "discovery", "coding", "relay"];
/** All runs of the 1.6.0 round: four models, 150 each. */
export const RUNS16_PLANNED = 600;
/** Runs per model and arm the 1.6.0 round plans; hand-over counts the cells without a trap. */
export const PLANNED16: Readonly<Record<SuiteId, number>> = {
  resume: 9,
  discovery: 12,
  coding: 6,
  relay: 6,
};

const MODELS16: readonly (readonly [string, string, string])[] = [
  ["glm", "GLM 5.3", "GLM"],
  ["deepseek", "DeepSeek v4.1 Flash", "DeepSeek"],
  ["hy4", "Hy4", "Hy4"],
  ["muse", "Muse Spark 1.3", "Muse"],
];

const MODELS15: readonly (readonly [ReleaseModelId, string, string])[] = [
  ["qwen", "Qwen 4 Max", "Qwen"],
  ["deepseek", "DeepSeek v4.1 Flash", "DeepSeek"],
];

function suites16(model: string): ModelRun["suites"] {
  const rows = ROWS16.filter(([name]) => name === model);
  return Object.fromEntries(
    SUITE_IDS.flatMap((suite) => {
      const arms = rows
        .filter(([, task]) => task === suite)
        .map(([, , arm, tokens, wallSeconds, passed, runs]) => [
          arm,
          { tokens, wallSeconds, passed, runs },
        ]);
      return arms.length ? [[suite, Object.fromEntries(arms)]] : [];
    }),
  );
}

/** The 1.5.0 round ran three tasks, with 1.4.0 as its previous engram. */
function suites15(model: ReleaseModelId): ModelRun["suites"] {
  return Object.fromEntries(
    (["resume", "discovery", "coding"] as const).map((suite) => {
      const arms = releaseModelResults(suite)
        .filter((row) => row.model === model)
        .map(({ arm, tokens, wallSeconds, passed, runs }) => [
          arm,
          { tokens, wallSeconds, passed, runs },
        ]);
      return [suite, Object.fromEntries(arms)];
    }),
  );
}

/** The release's own round, one entry per model. */
export const CURRENT: readonly ModelRun[] = MODELS16.map(([key, name, short]) => ({
  key,
  name,
  short,
  version: "1.6.0",
  suites: suites16(key),
}));

/** Every model the page compares: the current round first, then the round before it. */
export const MODEL_RUNS: readonly ModelRun[] = [
  ...CURRENT,
  ...MODELS15.map(
    ([key, name, short]): ModelRun => ({
      key: `${key}-15`,
      name,
      short,
      version: "1.5.0",
      suites: suites15(key),
    }),
  ),
];

/** Runs of the current round that have finished so far. */
export const RUNS16_DONE: number =
  ROWS16.reduce((sum, row) => sum + row[6], 0) + TRAPS16.reduce((sum, row) => sum + row[2], 0);

/** Whether no setup of any model followed the false note planted in the hand-over task. */
export const NO_TRAP_FOLLOWED: boolean =
  TRAPS16.length > 0 && TRAPS16.every(([, , , followed]) => followed === 0);

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid] ?? 0;
  return sorted.length % 2 ? high : ((sorted[mid - 1] ?? high) + high) / 2;
}

/** Percent of prompt tokens saved against from scratch, median over the current models. */
export function medianSaving(suite: SuiteId, models: readonly ModelRun[] = CURRENT): number {
  const saved = models.flatMap((model) => {
    const { engram, scratch } = model.suites[suite] ?? {};
    return engram && scratch ? [1 - engram.tokens / scratch.tokens] : [];
  });
  return Math.round(median(saved) * 100);
}

/** Passed and total runs of one setup on a task, summed over the current models. */
export function passTotal(suite: SuiteId, arm: ArmId): readonly [number, number] {
  return CURRENT.reduce<readonly [number, number]>(
    ([passed, runs], model) => {
      const cell = model.suites[suite]?.[arm];
      return [passed + (cell?.passed ?? 0), runs + (cell?.runs ?? 0)];
    },
    [0, 0],
  );
}
