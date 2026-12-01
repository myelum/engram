/** What the benchmark panels draw: the setups, the tasks and the reader's current view. */

import { BENCHMARK_DATASETS } from "../lib/benchmark-data.ts";
import {
  type ArmId,
  MODEL_RUNS,
  type ModelRun,
  type SuiteId,
  type Version,
} from "../lib/rounds.ts";

/** The task and model the benchmark panels show. */
export type View = { suite: SuiteId; model: string };

/** A compared setup and its colour token. */
export type Arm = { readonly id: ArmId; readonly color: string };

/** Newest engram first; the order of the squares and the table. */
export const ARMS: readonly Arm[] = [
  { id: "engram", color: "--mark-us" },
  { id: "previous", color: "--mark-prev" },
  { id: "older", color: "--mark-prev" },
  { id: "handoff", color: "--soft" },
  { id: "scratch", color: "--mark-ctx" },
];

/** The baseline's names: as a setup, after "than", as a single run and after "its". */
type Baseline = {
  readonly arm: string;
  readonly than: string;
  readonly run: string;
  readonly own: string;
};

/**
 * What the others are measured against: a fresh start, or in the hand-over a plain notes file
 * that the first agent leaves for the second.
 */
export function baseline(suite: SuiteId): Baseline {
  return suite === "relay"
    ? { arm: "Notes file", than: "with a notes file", run: "the notes-file run", own: "notes file" }
    : { arm: "From scratch", than: "from scratch", run: "a fresh start", own: "fresh start" };
}

/** A setup's name on a task, for a model whose newest engram is `version`. */
export function armName(arm: ArmId, version: Version, suite: SuiteId): string {
  const names: Readonly<Record<ArmId, string>> = {
    engram: `engram ${version}`,
    previous: version === "1.6.0" ? "engram 1.5.0" : "engram 1.4.0",
    older: "engram 1.4.0",
    handoff: "Written handoff",
    scratch: baseline(suite).arm,
  };
  return names[arm];
}

/** A task with its button label, what the agent had to do and the 1.6.0 round's time limit. */
export type Suite = {
  readonly id: SuiteId;
  readonly label: string;
  /** Seconds before a run was stopped and counted as failed. */
  readonly limit: number;
  readonly says: string;
};

/** The tasks in button order. */
export const SUITES: readonly Suite[] = [
  {
    id: "resume",
    label: "Resume",
    limit: 120,
    says: "The agent picks up a half-finished task in a new session. Three tasks, three tries each, at most 120 seconds.",
  },
  {
    id: "discovery",
    label: "Find code",
    limit: 120,
    says: "The agent names the file and lines that hold something. Four questions, three tries each, at most 120 seconds. A lookup has no earlier session, so no written handoff.",
  },
  {
    id: "coding",
    label: "Fix a bug",
    limit: 360,
    says: "The agent fixes a real Rust bug and a script grades it. Two bugs, three tries each, at most 360 seconds (240 in the 1.5.0 round).",
  },
  {
    id: "relay",
    label: "Hand over",
    limit: 360,
    says: "One agent fixes half a bug and a second one finishes it. Without engram, the first leaves a notes file or a written handoff. Tokens and time are the second agent's. Hy4 ran too few hand-overs to show.",
  },
];

/** Why a model has no numbers for a task. It names no setup: any one of them may be the gap. */
export function whyMissing(model: ModelRun, suite: SuiteId): string {
  if (model.version === "1.5.0" && suite === "relay")
    return "Hand over ran only in the 1.6.0 round.";
  return `${model.name} has too few runs of this task to show.`;
}

/** The time limit of a task in the round that ran `version`. */
export function limitOf(suite: SuiteId, version: Version): number {
  if (suite === "coding" && version === "1.5.0") return 240;
  return SUITES.find((s) => s.id === suite)?.limit ?? Number.POSITIVE_INFINITY;
}

/** Keeps `key` when that model has engram and baseline runs of the task, else the first that does. */
export function modelFor(runs: readonly ModelRun[], suite: SuiteId, key: string): string {
  const ran = runs.filter((model) => {
    const arms = model.suites[suite];
    return arms?.engram && arms.scratch;
  });
  return ran.some((model) => model.key === key) ? key : (ran[0]?.key ?? key);
}

/** The model run behind a button; throws for an unknown key. */
export function modelByKey(key: string): ModelRun {
  const found = MODEL_RUNS.find((model) => model.key === key);
  if (!found) throw new Error(`unknown model ${key}`);
  return found;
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
