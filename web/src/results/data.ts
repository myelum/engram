/** What the benchmark panels draw, shaped from the checked data modules in `lib/`. */

import { BENCHMARK_DATASETS } from "../lib/benchmark-data.ts";
import {
  passingCodingResults,
  RELEASE_SUITES,
  type ReleaseArm,
  type ReleaseModelId,
  type ReleaseResult,
  type ReleaseSuiteId,
  releaseModelResults,
} from "../lib/release-benchmark-data.ts";

/** The task and model the benchmark panels show. */
export type View = { suite: ReleaseSuiteId; model: ReleaseModelId | "both" };

/** A compared setup: its id, legend name and colour token. */
export type Arm = { readonly id: ReleaseArm; readonly name: string; readonly color: string };

/** Newest engram first; also the legend order. */
export const ARMS: readonly Arm[] = [
  { id: "engram", name: "engram 1.5.0", color: "--mark-us" },
  { id: "previous", name: "engram 1.4.0", color: "--mark-prev" },
  { id: "handoff", name: "Written handoff", color: "--soft" },
  { id: "scratch", name: "From scratch", color: "--mark-ctx" },
];

/** Display names of the models. */
export const MODELS: Readonly<Record<ReleaseModelId, string>> = {
  deepseek: "DeepSeek v4.1 Flash",
  qwen: "Qwen 4 Max",
};

/** The models in display order. */
export const MODEL_IDS: readonly ReleaseModelId[] = ["deepseek", "qwen"];

/** Prompt tokens one square stands for, per suite. */
export const SQUARE_TOKENS: Readonly<Record<ReleaseSuiteId, number>> = {
  resume: 100,
  discovery: 200,
  coding: 1000,
};

/** The suite's data; throws for an unknown id. */
export function suiteInfo(id: ReleaseSuiteId) {
  const suite = RELEASE_SUITES.find((s) => s.id === id);
  if (!suite) throw new Error(`unknown suite ${id}`);
  return suite;
}

/** One row per arm of the view, in `ARMS` order. */
export function rowsFor(view: View): readonly (ReleaseResult & { readonly arm: ReleaseArm })[] {
  const rows =
    view.model === "both"
      ? suiteInfo(view.suite).results
      : releaseModelResults(view.suite).filter((row) => row.model === view.model);
  return ARMS.flatMap(({ id }) => rows.filter((row) => row.arm === id));
}

/** Bug-fix token medians over passing runs only, for the table. */
export function passingTokens(group: View["model"], arm: ReleaseArm): number | undefined {
  return passingCodingResults(group).find((row) => row.arm === arm)?.tokens;
}

/** One model's panel of the earlier setup. */
export type Earlier = {
  readonly model: string;
  readonly note: string;
  /** engram 1.0, 1.3, 1.4, written handoff, from scratch. */
  readonly tokens: readonly number[];
};

/** Row labels of the earlier setup's bars, in the order of `Earlier.tokens`. */
export const EARLIER_ROWS = [
  { bar: "v10-boot", name: "engram 1.0", kind: "prior" },
  { bar: "v13-resume", name: "engram 1.3", kind: "prior" },
  { bar: "v14-brief", name: "engram 1.4", kind: "latest" },
  { bar: "handoff", name: "Handoff note", kind: "gap" },
  { bar: "scratch", name: "From scratch", kind: "" },
] as const;

function earlier(
  id: "qwen4" | "deepseek" | "neon",
  model: string,
  runs: number,
  passed: string,
): Earlier {
  const set = BENCHMARK_DATASETS.find((d) => d.id === id);
  if (!set) throw new Error(`unknown dataset ${id}`);
  const bars = EARLIER_ROWS.map((row) => set.bars.find((b) => b.id === row.bar));
  const latest = bars[2];
  return {
    model,
    note: `${runs} runs · 1.4 passed ${passed}, ${latest?.medianSeconds.toFixed(1)} s`,
    tokens: bars.map((b) => b?.tokens ?? 0),
  };
}

/** The earlier setup (engram 1.0 to 1.4), one panel per model. */
export const EARLIER: readonly Earlier[] = [
  earlier("qwen4", "Qwen 4 Max", 45, "9/9"),
  earlier("deepseek", "DeepSeek v4.1 Flash", 45, "9/9"),
  earlier("neon", "Gemini 4 Neon Medium", 15, "3/3"),
];
