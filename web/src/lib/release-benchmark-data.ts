/**
 * Engram 1.4.0 against 1.5.0: 192 sandboxed Pi runs (DeepSeek v4.1 Flash, Qwen 4 Max) on
 * 2026-11-30. Numbers copy docs/BENCHMARK-REPORT.md section 11.1. Pure data, no React or DOM.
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
