/**
 * Engram 1.4.0 against 1.5.0: 192 sandboxed Pi runs (DeepSeek v4.1 Flash, Qwen 4 Max) on
 * 2026-11-30. Numbers copy docs/BENCHMARK-REPORT.md sections 11.1 and 11.2. Per-model wall times
 * over all runs come from the raw isolated runs. Pure data.
 */

export type ReleaseArm = "scratch" | "handoff" | "previous" | "engram";

export type ReleaseResult = {
  readonly arm: ReleaseArm;
  /** Median prompt tokens of both models' runs. */
  readonly tokens: number;
  readonly passed: number;
  readonly runs: number;
  /** Median wall time. */
  readonly wallSeconds: number;
};

export type ReleaseSuiteId = "resume" | "discovery" | "coding";

export type ReleaseSuite = {
  readonly id: ReleaseSuiteId;
  readonly label: string;
  readonly caption: string;
  /** One arm per entry, newest engram first. Discovery has no handoff arm. */
  readonly results: readonly ReleaseResult[];
};

export const RELEASE_ARM_NAMES: Readonly<Record<ReleaseArm, string>> = {
  scratch: "From scratch",
  handoff: "Written handoff",
  previous: "Engram 1.4.0",
  engram: "Engram 1.5.0",
};

function result(
  arm: ReleaseArm,
  tokens: number,
  passed: number,
  runs: number,
  wallSeconds: number,
): ReleaseResult {
  return { arm, tokens, passed, runs, wallSeconds };
}

export const RELEASE_SUITES: readonly ReleaseSuite[] = [
  {
    id: "resume",
    label: "Resume",
    caption:
      "Pick up an unfinished task: three tasks, three repeats per model, a 120-second limit.",
    results: [
      result("engram", 11_278, 18, 18, 14.8),
      result("previous", 13_712, 17, 18, 18.4),
      result("handoff", 22_848, 17, 18, 20.1),
      result("scratch", 22_688, 16, 18, 22.8),
    ],
  },
  {
    id: "discovery",
    label: "Find code",
    caption:
      "Name the file and lines that hold something: four questions, three repeats per model. No handoff arm, because a lookup has no earlier session.",
    results: [
      result("engram", 13_238, 24, 24, 12.3),
      result("previous", 65_144, 24, 24, 36.1),
      result("scratch", 15_805, 24, 24, 12.1),
    ],
  },
  {
    id: "coding",
    label: "Fix a bug",
    caption:
      "Two real Rust bugs, three repeats per model, graded by the gate described above, a 240-second limit.",
    results: [
      result("engram", 194_737, 10, 12, 117.3),
      result("previous", 200_681, 12, 12, 131.4),
      result("handoff", 252_349, 10, 12, 131.8),
      result("scratch", 346_631, 11, 12, 161.1),
    ],
  },
];

export type ReleaseModelId = "deepseek" | "qwen";

export const RELEASE_MODEL_NAMES: Readonly<Record<ReleaseModelId, string>> = {
  deepseek: "DeepSeek v4.1 Flash",
  qwen: "Qwen 4 Max",
};

export type ReleaseModelResult = ReleaseResult & { readonly model: ReleaseModelId };

/** [arm, tokens, passed, median wall seconds]; `runs` is shared by a suite. */
type ModelRow = readonly [ReleaseArm, number, number, number];

const MODEL_ROWS: Readonly<
  Record<ReleaseSuiteId, { runs: number } & Record<ReleaseModelId, readonly ModelRow[]>>
> = {
  resume: {
    runs: 9,
    deepseek: [
      ["engram", 14_102, 9, 16.7],
      ["previous", 23_817, 8, 18.2],
      ["handoff", 38_125, 8, 16.4],
      ["scratch", 51_679, 7, 22.9],
    ],
    qwen: [
      ["engram", 5_908, 9, 13.5],
      ["previous", 9_146, 9, 18.7],
      ["handoff", 14_152, 9, 23.3],
      ["scratch", 16_520, 9, 22.7],
    ],
  },
  discovery: {
    runs: 12,
    deepseek: [
      ["engram", 17_851, 12, 10.9],
      ["previous", 52_154, 12, 21.4],
      ["scratch", 22_087, 12, 9.2],
    ],
    qwen: [
      ["engram", 10_652, 12, 14.6],
      ["previous", 66_582, 12, 39.3],
      ["scratch", 9_567, 12, 14.4],
    ],
  },
  coding: {
    runs: 6,
    deepseek: [
      ["engram", 152_534, 5, 83.5],
      ["previous", 150_578, 6, 69.8],
      ["handoff", 220_413, 6, 85.2],
      ["scratch", 314_590, 6, 108.0],
    ],
    qwen: [
      ["engram", 215_694, 5, 153.7],
      ["previous", 256_310, 6, 209.9],
      ["handoff", 252_349, 4, 192.4],
      ["scratch", 385_441, 5, 216.6],
    ],
  },
};

/** One row per model and arm of a suite, DeepSeek first. */
export function releaseModelResults(id: ReleaseSuiteId): readonly ReleaseModelResult[] {
  const { runs, ...models } = MODEL_ROWS[id];
  return (["deepseek", "qwen"] as const).flatMap((model) =>
    models[model].map(([arm, tokens, passed, wallSeconds]) => ({
      ...result(arm, tokens, passed, runs, wallSeconds),
      model,
    })),
  );
}

export type CodingView = "both" | ReleaseModelId;

/** A coding row over passing runs; `allRunsTokens` is set whenever any of its runs failed. */
export type PassingResult = ReleaseResult & { readonly allRunsTokens?: number };

/**
 * [median tokens, median wall seconds] of the passing runs, for arms that had a failed run.
 * From report section 11.2; halves round up. Arms that passed everything keep the all-runs figures.
 */
const CODING_PASSING: Readonly<
  Record<CodingView, Partial<Record<ReleaseArm, readonly [number, number]>>>
> = {
  both: { engram: [194_737, 104.2], handoff: [225_025, 116.8], scratch: [340_282, 160.6] },
  deepseek: { engram: [191_734, 74] },
  qwen: { engram: [197_740, 139], handoff: [225_025, 149.7], scratch: [340_282, 211.3] },
};

/** What it took to ship a verified fix: timed-out runs shipped nothing, so they are left out. */
export function passingCodingResults(view: CodingView): readonly PassingResult[] {
  const rows =
    view === "both"
      ? getReleaseSuite("coding").results
      : releaseModelResults("coding").filter((row) => row.model === view);
  return rows.map((row) => {
    const passing = CODING_PASSING[view][row.arm];
    if (!passing) return row;
    const [tokens, wallSeconds] = passing;
    return { ...row, tokens, wallSeconds, allRunsTokens: row.tokens };
  });
}

/** A DeepSeek resume time as the table prints it, so the sentence cannot disagree with it. */
function resumeWall(arm: ReleaseArm): string {
  const row = releaseModelResults("resume").find((r) => r.model === "deepseek" && r.arm === arm);
  return `${row?.wallSeconds.toFixed(1)} s`;
}

/** What each suite's per-model plot shows, losses included. */
export const RELEASE_READINGS: Readonly<Record<ReleaseSuiteId, string>> = {
  resume: `With Qwen 4 Max, 1.5.0 is lowest on both axes. With DeepSeek it reads the fewest tokens, but the written handoff finished sooner: ${resumeWall("handoff")} against ${resumeWall("engram")}.`,
  discovery:
    "1.5.0 is far ahead of 1.4.0 on both models. Against plain search it is mixed: slower on both models, and with Qwen it also reads more tokens.",
  coding:
    "1.5.0 passed 10 of 12 runs against 12 of 12 for 1.4.0. With DeepSeek, 1.4.0 is lower on both axes. With Qwen, 1.5.0 is lower on both but failed one run.",
};

export const RELEASE_METHOD: readonly string[] = [
  "Pi with DeepSeek v4.1 Flash and Qwen 4 Max, thinking at max, on a pinned clone of the same 40-crate workspace.",
  "Every run saw only a fresh clone, an empty home, its own arm's binary and its own ledger. Coding runs were graded inside an offline sandbox.",
  "Small samples (6 to 12 runs per model, suite and arm) on one machine. Only Pi was measured.",
  "An earlier 144-run pass without sandboxing is not used: some of its runs read files outside their clone.",
];

/** The total number of runs behind the suites above. */
export function releaseRunCount(suites: readonly ReleaseSuite[] = RELEASE_SUITES): number {
  return suites.reduce(
    (total, suite) => total + suite.results.reduce((sum, row) => sum + row.runs, 0),
    0,
  );
}

/** The suite by id; the first suite if an id is ever unknown. */
export function getReleaseSuite(id: ReleaseSuiteId): ReleaseSuite {
  const found = RELEASE_SUITES.find((suite) => suite.id === id) ?? RELEASE_SUITES[0];
  if (!found) throw new Error("no release suites");
  return found;
}

/** The row for one arm in a suite, if the suite ran it. */
export function releaseResult(suite: ReleaseSuite, arm: ReleaseArm): ReleaseResult | undefined {
  return suite.results.find((row) => row.arm === arm);
}
