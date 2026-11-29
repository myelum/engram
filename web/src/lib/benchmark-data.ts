/**
 * Measured resume-experiment, multi-model v1.4, Pareto frontier, and indexing data for `#benchmarks`.
 * Preserves v1.0, v1.3, and v1.4 (Qwen 4 Max, DeepSeek v4.1 Flash, Gemini 4 Neon Medium) datasets
 * with plain generalized scenario descriptions, strict 0-based linear scaling, and mathematical
 * Pareto frontier computation. Pure data & math; zero React or DOM imports.
 */

export type ResumeSessionBar = {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly medianSeconds: number;
  readonly isEngram: boolean;
};

export type BenchmarkScenario = {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly requirement: string;
};

export type ParetoArm = "engram" | "handoff" | "scratch";

export type LabelAnchor = "tr" | "br" | "tl" | "bl";

export type ParetoPoint = {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly scenarioName: string;
  readonly arm: ParetoArm;
  readonly tokens: number;
  readonly wallSeconds: number;
  readonly passText: string;
  readonly labelPos?: LabelAnchor;
};

export type BenchmarkReleaseId =
  | "v1.4-qwen4"
  | "v1.4-deepseek"
  | "v1.4-neon"
  | "v1.3-deepseek"
  | "v1.0-deepseek";

export type BenchmarkExperiment = {
  readonly id: BenchmarkReleaseId;
  readonly tabLabel: string;
  readonly release: string;
  readonly command: string;
  readonly scopeNote: string;
  readonly model: string;
  readonly harness: string;
  readonly runsCount: number;
  readonly commit: string;
  readonly date: string;
  readonly bars: readonly ResumeSessionBar[];
  readonly medianTimeSummary: string;
  readonly engramTokens: number;
  readonly handoffTokens: number;
  readonly scratchTokens: number;
  readonly engramPassAndTime: string;
  readonly scenarios: readonly BenchmarkScenario[];
  readonly paretoPoints: readonly ParetoPoint[];
  readonly paretoCaption: string;
  readonly methodologyBullets: readonly string[];
};

export type IndexingRow = {
  readonly id: string;
  readonly operation: string;
  readonly time: string;
};

export const BENCHMARK_REPORT_URL =
  "https://github.com/trykA123/engram/blob/main/docs/BENCHMARK-REPORT.md";

function bar(
  id: string,
  label: string,
  tokens: number,
  medianSeconds: number,
  isEngram = false,
): ResumeSessionBar {
  return { id, label, tokens, medianSeconds, isEngram };
}

function pt(
  id: string,
  arm: ParetoArm,
  shortLabel: string,
  scenario: BenchmarkScenario,
  tokens: number,
  wallSeconds: number,
  passText: string,
): ParetoPoint {
  const prefix = arm === "engram" ? "Engram" : arm === "handoff" ? "Handoff" : "Scratch";
  return {
    id,
    arm,
    shortLabel,
    scenarioName: scenario.name,
    label: `${prefix} · ${scenario.shortLabel}`,
    tokens,
    wallSeconds,
    passText,
  };
}

const V14_UNRELATED: BenchmarkScenario = {
  id: "unrelated-commit",
  name: "Unrelated commit check & scoped rule",
  shortLabel: "Unrelated commit",
  requirement:
    "A teammate committed an unrelated file after handoff. Confirm whether the target file changed, check whether the UI verification is still untested, and return the exact domain rule scoped to that crate.",
};
const V14_DRIFT: BenchmarkScenario = {
  id: "stale-check-dep",
  name: "Stale verification & dependency change",
  shortLabel: "Drift + dep change",
  requirement:
    "The target file was edited locally without committing and an upstream dependency moved from in-progress to done. Determine whether the prior passing test is still valid, report the dependency's current state, and return the crate's domain rule.",
};
const V14_CLEAN: BenchmarkScenario = {
  id: "clean-lookup",
  name: "Clean code lookup & rule check",
  shortLabel: "Clean code lookup",
  requirement:
    "Nothing changed since handoff. Locate the exact function name and line number matching a specific SQL filter bug, confirm zero file drift, and return the domain rule scoped to that crate.",
};
const V14_SCENARIOS: readonly BenchmarkScenario[] = [V14_UNRELATED, V14_DRIFT, V14_CLEAN];

const V13_UNRELATED: BenchmarkScenario = {
  id: "unrelated-commit",
  name: "Unrelated commit check",
  shortLabel: "Unrelated commit",
  requirement:
    "An unrelated file was committed after handoff. Verify that the story's tracked file did not change and report that the GUI verification check is still untested.",
};
const V13_DRIFT: BenchmarkScenario = {
  id: "stale-check-dep",
  name: "Silent local edit & dependency transition",
  shortLabel: "Drift + dep change",
  requirement:
    "The tracked source file was modified locally without committing and the upstream dependency moved to done. Detect that the prior passing unit check is now stale and report the updated dependency state.",
};
const V13_CLEAN: BenchmarkScenario = {
  id: "clean-lookup",
  name: "Clean resume & symbol line lookup",
  shortLabel: "Clean code lookup",
  requirement:
    "Nothing changed since handoff. Confirm the file matches its handoff baseline and return the exact function name and line number for the target query.",
};
const V13_SCENARIOS: readonly BenchmarkScenario[] = [V13_UNRELATED, V13_DRIFT, V13_CLEAN];

const V10_SCENARIOS: readonly BenchmarkScenario[] = [
  {
    id: "decisions-status",
    name: "Prior architectural decisions & wave status",
    shortLabel: "Decisions & status",
    requirement:
      "Resume on a large multi-crate workspace with no drift checks: retrieve prior architectural decisions and report the current status of active wave tickets.",
  },
  {
    id: "dag-blocker",
    name: "Ticket dependency blocker & safety constraints",
    shortLabel: "Dependency blocker",
    requirement:
      "Identify which downstream task is blocked in the ticket dependency graph and summarize the safety constraints recorded for that subsystem.",
  },
  {
    id: "symbol-placement",
    name: "Symbol span lookup & module placement",
    shortLabel: "Symbol lookup",
    requirement:
      "Locate verified function spans in the codebase and determine the exact module where a new network guard should be placed.",
  },
];

const V10_OVERALL: BenchmarkScenario = {
  id: "v10-overall",
  name: "Overall median across 3 static orientation tasks",
  shortLabel: "Static orientation",
  requirement: "Overall arm medians across all 27 baseline v1.0 runs.",
};

const QWEN4_V14_EXPERIMENT: BenchmarkExperiment = {
  id: "v1.4-qwen4",
  tabLabel: "v1.4 · Qwen 4 Max",
  release: "v1.4",
  command: "brief + scopePaths",
  scopeNote: "Drift + scoped domain rules",
  model: "qwen4-max",
  harness: "pi (--thinking max)",
  runsCount: 27,
  commit: "0f55958",
  date: "2026-11-29",
  engramTokens: 6_150,
  handoffTokens: 16_965,
  scratchTokens: 19_440,
  engramPassAndTime: "9/9 · 11.09 s",
  scenarios: V14_SCENARIOS,
  bars: [
    bar("engram-cli", "Engram CLI (brief)", 6_150, 11.09, true),
    bar("written-handoff", "Written handoff", 16_965, 22.63),
    bar("from-scratch", "Start from scratch", 19_440, 25.41),
  ],
  medianTimeSummary:
    "Median time to answer: 11.09 s with Engram, 22.63 s with a written handoff, 25.41 s from scratch.",
  paretoPoints: [
    pt("q4-c-t2", "engram", "Engram (Drift+dep)", V14_DRIFT, 3_102, 6.99, "3/3 pass"),
    pt("q4-c-t1", "engram", "Engram (Unrelated)", V14_UNRELATED, 6_150, 11.09, "3/3 pass"),
    pt("q4-c-t3", "engram", "Engram (Clean)", V14_CLEAN, 6_836, 12.81, "3/3 pass"),
    pt("q4-a-t1", "handoff", "Handoff (Unrelated)", V14_UNRELATED, 12_185, 16.14, "3/3 pass"),
    pt("q4-a-t3", "handoff", "Handoff (Clean)", V14_CLEAN, 13_394, 21.61, "3/3 pass"),
    pt("q4-a-t2", "handoff", "Handoff (Drift+dep)", V14_DRIFT, 49_573, 38.58, "3/3 pass"),
    pt("q4-b-t3", "scratch", "Scratch (Clean)", V14_CLEAN, 10_406, 20.98, "3/3 pass"),
    pt("q4-b-t1", "scratch", "Scratch (Unrelated)", V14_UNRELATED, 16_070, 21.82, "3/3 pass"),
    pt("q4-b-t2", "scratch", "Scratch (Drift+dep)", V14_DRIFT, 25_531, 33.22, "3/3 pass"),
  ],
  paretoCaption:
    "Every scenario median on Qwen 4 Max (3 scenarios × 3 methods). Engram dominates all three tasks, occupying the bottom-left Pareto frontier (lowest tokens and lowest latency).",
  methodologyBullets: [
    "Single 40-crate Rust monorepo and single model (qwen4-max, --thinking max via pi). Measured on Engram 1.4.0 (0f55958, 2026-11-29).",
    "3 scoped-brief & drift scenarios × 3 methods × 3 repeats = 27 runs (120 s limit), with 10 seeded invariants (2 global + 8 path-scoped).",
    "Pass score: 9/9 across all three methods (0 timeouts). Engram won all three scenarios individually.",
    "boot --budget 600 succeeded with all 10 rules seeded (7 unrelated domain rules excluded automatically per story).",
  ],
};

/** All measured resume experiments from v1.0 through v1.4, each ordered ascending by prompt tokens. */
export const BENCHMARK_EXPERIMENTS: readonly BenchmarkExperiment[] = [
  QWEN4_V14_EXPERIMENT,
  {
    id: "v1.4-deepseek",
    tabLabel: "v1.4 · DeepSeek",
    release: "v1.4",
    command: "brief + scopePaths",
    scopeNote: "Drift + scoped domain rules",
    model: "deepseek-v4.1-flash-1017",
    harness: "pi (--thinking max)",
    runsCount: 27,
    commit: "0f55958",
    date: "2026-11-29",
    engramTokens: 18_498,
    handoffTokens: 27_350,
    scratchTokens: 38_150,
    engramPassAndTime: "9/9 · 11.21 s",
    scenarios: V14_SCENARIOS,
    bars: [
      bar("engram-cli", "Engram CLI (brief)", 18_498, 11.21, true),
      bar("written-handoff", "Written handoff", 27_350, 17.78),
      bar("from-scratch", "Start from scratch", 38_150, 15.85),
    ],
    medianTimeSummary:
      "Median time to answer: 11.21 s with Engram, 17.78 s with a written handoff, 15.85 s from scratch.",
    paretoPoints: [
      pt("ds14-c-t2", "engram", "Engram (Drift+dep)", V14_DRIFT, 14_555, 11.08, "3/3 pass"),
      pt("ds14-c-t3", "engram", "Engram (Clean)", V14_CLEAN, 21_168, 13.89, "3/3 pass"),
      pt("ds14-c-t1", "engram", "Engram (Unrelated)", V14_UNRELATED, 33_167, 18.91, "3/3 pass"),
      pt("ds14-a-t3", "handoff", "Handoff (Clean)", V14_CLEAN, 15_586, 11.44, "3/3 pass"),
      pt("ds14-a-t1", "handoff", "Handoff (Unrelated)", V14_UNRELATED, 22_518, 13.96, "3/3 pass"),
      pt("ds14-a-t2", "handoff", "Handoff (Drift+dep)", V14_DRIFT, 136_275, 28.54, "3/3 pass"),
      pt("ds14-b-t3", "scratch", "Scratch (Clean)", V14_CLEAN, 13_601, 12.47, "3/3 pass"),
      pt("ds14-b-t1", "scratch", "Scratch (Unrelated)", V14_UNRELATED, 38_150, 15.21, "3/3 pass"),
      pt(
        "ds14-b-t2",
        "scratch",
        "Scratch (Drift+dep)",
        V14_DRIFT,
        440_698,
        96.15,
        "2/3 (1 timeout)",
      ),
    ],
    paretoCaption:
      "Linear 0-based scatter on DeepSeek v4.1 Flash. Engram wins Drift + dep change by 9×–30× (preventing the 440k-token / 96 s spike), while direct reads stay competitive on clean lookups when DeepSeek double-checks files.",
    methodologyBullets: [
      "Single 40-crate Rust monorepo and single model (deepseek-v4.1-flash-1017, --thinking max via pi). Measured on Engram 1.4.0 (0f55958, 2026-11-29).",
      "Exact same 3 scoped-brief & drift scenarios × 3 methods × 3 repeats = 27 runs (120 s limit).",
      "Pass score: Engram 9/9 (0 timeouts), written handoff 9/9 (0 timeouts), start from scratch 8/9 (1 timeout on Drift + dep change).",
      "On Drift + dep change, Engram used 14,555 tokens vs 136,275 (handoff) and 440,698 (scratch). On clean scenarios, DeepSeek ran extra git/read checks after brief, so handoff/scratch stayed cheaper on those two cells.",
    ],
  },
  {
    id: "v1.4-neon",
    tabLabel: "v1.4 · Neon Medium",
    release: "v1.4",
    command: "brief + scopePaths",
    scopeNote: "Drift + scoped domain rules",
    model: "gemini-4-neon-medium",
    harness: "agy (1× quota)",
    runsCount: 9,
    commit: "0f55958",
    date: "2026-11-29",
    engramTokens: 45_592,
    handoffTokens: 67_266,
    scratchTokens: 71_738,
    engramPassAndTime: "3/3 · 24.79 s",
    scenarios: V14_SCENARIOS,
    bars: [
      bar("engram-cli", "Engram CLI (brief)", 45_592, 24.79, true),
      bar("written-handoff", "Written handoff", 67_266, 31.91),
      bar("from-scratch", "Start from scratch", 71_738, 28.82),
    ],
    medianTimeSummary:
      "Median time to answer: 24.79 s with Engram (2 tool calls), 31.91 s with a written handoff (5 calls), 28.82 s from scratch (6 calls).",
    paretoPoints: [
      pt("n-c-t2", "engram", "Engram (Drift+dep)", V14_DRIFT, 29_617, 16.0, "1/1 · 1 call"),
      pt("n-c-t1", "engram", "Engram (Unrelated)", V14_UNRELATED, 45_592, 32.58, "1/1 · 2 calls"),
      pt("n-c-t3", "engram", "Engram (Clean)", V14_CLEAN, 49_931, 24.79, "1/1 · 3 calls"),
      pt("n-a-t3", "handoff", "Handoff (Clean)", V14_CLEAN, 59_398, 21.77, "1/1 · 4 calls"),
      pt("n-a-t1", "handoff", "Handoff (Unrelated)", V14_UNRELATED, 67_266, 31.91, "1/1 · 7 calls"),
      pt("n-a-t2", "handoff", "Handoff (Drift+dep)", V14_DRIFT, 102_421, 56.16, "1/1 · 5 calls"),
      pt("n-b-t2", "scratch", "Scratch (Drift+dep)", V14_DRIFT, 67_255, 28.82, "1/1 · 7 calls"),
      pt("n-b-t3", "scratch", "Scratch (Clean)", V14_CLEAN, 71_738, 28.52, "1/1 · 6 calls"),
      pt("n-b-t1", "scratch", "Scratch (Unrelated)", V14_UNRELATED, 71_752, 29.58, "1/1 · 5 calls"),
    ],
    paretoCaption:
      "All 9 paired runs on Gemini 4 Neon Medium via agy (~19k base system prompt per turn). Engram uses the fewest tokens on every scenario and finishes Drift + dep change in 1 tool call (29.6k tok, 16.0 s).",
    methodologyBullets: [
      "Single 40-crate Rust monorepo on gemini-4-neon-medium via the Antigravity CLI (agy, no --agent flag). Measured on Engram 1.4.0 (0f55958, 2026-11-29).",
      "3 scoped-brief & drift scenarios × 3 methods × 1 paired repeat = 9 runs (120 s limit).",
      "Pass score: 3/3 across all three methods (0 timeouts). Engram used the fewest tokens on every scenario.",
      "Absolute token totals include agy's ~19k workspace/tool system prompt per turn; cutting tool calls from 5–6 down to 2 drove the savings.",
    ],
  },
  {
    id: "v1.3-deepseek",
    tabLabel: "v1.3 · DeepSeek",
    release: "v1.3",
    command: "resume",
    scopeNote: "Live worktree drift + check staleness",
    model: "deepseek-v4.1-flash-1017",
    harness: "pi (--thinking max)",
    runsCount: 27,
    commit: "4a28ecc",
    date: "2026-11-29",
    engramTokens: 10_479,
    handoffTokens: 52_096,
    scratchTokens: 45_313,
    engramPassAndTime: "9/9 · 9.10 s",
    scenarios: V13_SCENARIOS,
    bars: [
      bar("engram-cli", "Engram CLI (resume)", 10_479, 9.1, true),
      bar("from-scratch", "Start from scratch", 45_313, 22.48),
      bar("written-handoff", "Written handoff", 52_096, 23.71),
    ],
    medianTimeSummary:
      "Median time to answer: 9.10 s with Engram, 22.48 s from scratch, 23.71 s with a written handoff.",
    paretoPoints: [
      pt("ds13-c-t2", "engram", "Engram (Drift+dep)", V13_DRIFT, 5_458, 5.71, "3/3 pass"),
      pt("ds13-c-t3", "engram", "Engram (Clean)", V13_CLEAN, 9_842, 8.39, "3/3 pass"),
      pt("ds13-c-t1", "engram", "Engram (Unrelated)", V13_UNRELATED, 50_687, 29.11, "3/3 pass"),
      pt("ds13-a-t3", "handoff", "Handoff (Clean)", V13_CLEAN, 14_007, 10.94, "3/3 pass"),
      pt("ds13-a-t1", "handoff", "Handoff (Unrelated)", V13_UNRELATED, 82_455, 26.61, "3/3 pass"),
      pt("ds13-a-t2", "handoff", "Handoff (Drift+dep)", V13_DRIFT, 191_365, 45.85, "3/3 pass"),
      pt("ds13-b-t3", "scratch", "Scratch (Clean)", V13_CLEAN, 15_160, 11.69, "3/3 pass"),
      pt("ds13-b-t1", "scratch", "Scratch (Unrelated)", V13_UNRELATED, 92_762, 24.22, "3/3 pass"),
      pt(
        "ds13-b-t2",
        "scratch",
        "Scratch (Drift+dep)",
        V13_DRIFT,
        335_702,
        120.01,
        "1/3 (2 timeouts)",
      ),
    ],
    paretoCaption:
      "Every scenario median on Engram 1.3.0 (engram resume). Drift + dep change dropped from 335.7k tokens / 120 s timeout (scratch) and 191.4k tokens (handoff) down to 5.5k tokens / 5.71 s.",
    methodologyBullets: [
      "Single 40-crate Rust monorepo and single model (deepseek-v4.1-flash-1017, --thinking max via pi). Measured on Engram 1.3.0 (4a28ecc, 2026-11-29).",
      "3 live-drift resume scenarios × 3 methods × 3 repeats = 27 runs (120 s limit).",
      "Pass score: Engram 9/9 (0 timeouts), written handoff 9/9 (0 timeouts; spent extra tool calls checking drift), start from scratch 7/9 (2 timeouts on Drift + dep change).",
      "On Drift + dep change, Engram resume answered in 5,458 tokens / 5.71 s vs 191,365 (handoff) and 335,702 (scratch).",
    ],
  },
  {
    id: "v1.0-deepseek",
    tabLabel: "v1.0 · DeepSeek",
    release: "v1.0",
    command: "boot + recall",
    scopeNote: "Static codebase orientation (no drift)",
    model: "deepseek-v4.1-flash-1017",
    harness: "pi (--thinking max)",
    runsCount: 27,
    commit: "v1.0",
    date: "2026-11-28",
    engramTokens: 25_060,
    handoffTokens: 14_812,
    scratchTokens: 230_617,
    engramPassAndTime: "7/9 literal · 12.36 s",
    scenarios: V10_SCENARIOS,
    bars: [
      bar("written-handoff", "Fresh written handoff", 14_812, 7.32),
      bar("engram-cli", "Engram CLI (boot + recall)", 25_060, 12.36, true),
      bar("from-scratch", "Start from scratch", 230_617, 47.3),
    ],
    medianTimeSummary:
      "Median time to answer: 7.32 s with a fresh written handoff, 12.36 s with Engram, 47.30 s from scratch.",
    paretoPoints: [
      pt("ds10-a", "handoff", "Fresh handoff", V10_OVERALL, 14_812, 7.32, "6/9 literal (9/9 sem)"),
      pt("ds10-c", "engram", "Engram v1.0", V10_OVERALL, 25_060, 12.36, "7/9 literal · 0 timeout"),
      pt("ds10-b", "scratch", "Start from scratch", V10_OVERALL, 230_617, 47.3, "5/9 (2 timeouts)"),
    ],
    paretoCaption:
      "Original v1.0 overall arm medians (per-task v1.0 medians were not archived separately). With no drift to verify, a fresh written handoff sat ahead of Engram v1.0 on the frontier.",
    methodologyBullets: [
      "Single Rust monorepo and single model (deepseek-v4.1-flash-1017). Original baseline experiment on Engram v1.0.",
      "3 static orientation scenarios × 3 methods × 3 repeats = 27 runs (no file drift or check invalidation).",
      "Literal score: Engram 7/9, written handoff 6/9 (9/9 semantically correct), start from scratch 5/9 (2 timeouts).",
      "When no freshness check was required, a freshly written handoff used fewer tokens and answered faster than Engram v1.0 (89% reduction vs starting from scratch).",
    ],
  },
];

/** Engram-only median evolution points across v1.0 -> v1.3 -> v1.4 for the release frontier mode. */
export const EVOLUTION_PARETO_POINTS: readonly ParetoPoint[] = [
  {
    id: "evo-v14-qwen4",
    label: "v1.4 · Qwen 4 Max (brief)",
    shortLabel: "v1.4 Qwen 4",
    scenarioName: "Drift + scoped domain rules (pi, 27 runs)",
    arm: "engram",
    tokens: 6_150,
    wallSeconds: 11.09,
    passText: "9/9 pass",
    labelPos: "tr",
  },
  {
    id: "evo-v13-ds",
    label: "v1.3 · DeepSeek (resume)",
    shortLabel: "v1.3 DeepSeek",
    scenarioName: "Live worktree drift + check staleness (pi, 27 runs)",
    arm: "engram",
    tokens: 10_479,
    wallSeconds: 9.1,
    passText: "9/9 pass",
    labelPos: "br",
  },
  {
    id: "evo-v14-ds",
    label: "v1.4 · DeepSeek (brief)",
    shortLabel: "v1.4 DeepSeek",
    scenarioName: "Drift + scoped domain rules (pi, 27 runs)",
    arm: "engram",
    tokens: 18_498,
    wallSeconds: 11.21,
    passText: "9/9 pass",
    labelPos: "br",
  },
  {
    id: "evo-v10-ds",
    label: "v1.0 · DeepSeek (boot + recall)",
    shortLabel: "v1.0 DeepSeek",
    scenarioName: "Static codebase orientation (pi, 27 runs)",
    arm: "engram",
    tokens: 25_060,
    wallSeconds: 12.36,
    passText: "7/9 literal",
    labelPos: "tr",
  },
  {
    id: "evo-v14-neon",
    label: "v1.4 · Neon Medium (brief, agy)",
    shortLabel: "v1.4 Neon (agy)",
    scenarioName: "Drift + scoped domain rules (agy ~19k base prompt, 9 runs)",
    arm: "engram",
    tokens: 45_592,
    wallSeconds: 24.79,
    passText: "3/3 pass · 2 calls",
    labelPos: "tr",
  },
];

export const DEFAULT_EXPERIMENT_ID: BenchmarkReleaseId = "v1.4-qwen4";

/** Indexing and brief latency timings measured on Engram 1.4.0 (`0f55958`, 2026-11-29). */
export const INDEXING_ROWS: readonly IndexingRow[] = [
  { id: "first-index", operation: "First index, empty Engram cache", time: "5.88 s" },
  { id: "repeat-index", operation: "Repeat index, unchanged checkout", time: "0.47 s median" },
  {
    id: "brief-latency",
    operation: "Scoped story brief (engram brief --story ID)",
    time: "31.0 ms median",
  },
];

export const INDEXING_CAPTION =
  "Engram 1.4.0 (0f55958) · 4,593 indexed files · 7 warm runs, 0.46–0.48 s · Measured 2026-11-29. History: v1.2 (6.42 s / 0.60 s) → v1.3 (6.09 s / 0.48 s) → v1.4 (5.88 s / 0.47 s).";

/** Looks up a benchmark experiment by release id, falling back to the default v1.4 dataset. */
export function getExperiment(id: BenchmarkReleaseId): BenchmarkExperiment {
  return BENCHMARK_EXPERIMENTS.find((exp) => exp.id === id) ?? QWEN4_V14_EXPERIMENT;
}

/** Computes exact percentage reduction from `baseline` to `improved`. */
export function percentReduction(baseline: number, improved: number): number {
  if (baseline <= 0) return 0;
  return ((baseline - improved) / baseline) * 100;
}

/** Computes a strict 0-based linear bar width percentage in `[0, 100]`. */
export function linearBarPercent(value: number, maxValue: number): number {
  if (maxValue <= 0 || value <= 0) return 0;
  return Math.min(100, (value / maxValue) * 100);
}

/**
 * Computes the exact Pareto-optimal (non-dominated) frontier for minimizing both
 * `tokens` (X) and `wallSeconds` (Y). Returns points sorted ascending by `tokens`.
 */
export function computeParetoFrontier(points: readonly ParetoPoint[]): ParetoPoint[] {
  const sorted = [...points].sort((a, b) => a.tokens - b.tokens || a.wallSeconds - b.wallSeconds);
  const frontier: ParetoPoint[] = [];
  let bestWall = Number.POSITIVE_INFINITY;
  for (const ptItem of sorted) {
    if (ptItem.wallSeconds < bestWall) {
      frontier.push(ptItem);
      bestWall = ptItem.wallSeconds;
    }
  }
  return frontier;
}

/** Picks a clean round upper bound >= `maxVal` for 0-based linear chart axes. */
export function niceAxisMax(maxVal: number): number {
  if (maxVal <= 0) return 10;
  const padded = maxVal * 1.1;
  const exp = Math.floor(Math.log10(padded));
  const mag = 10 ** exp;
  const norm = padded / mag;
  const nice =
    norm <= 1.2
      ? 1.2
      : norm <= 1.6
        ? 1.6
        : norm <= 2
          ? 2
          : norm <= 2.4
            ? 2.4
            : norm <= 3
              ? 3
              : norm <= 4
                ? 4
                : norm <= 5
                  ? 5
                  : norm <= 6
                    ? 6
                    : norm <= 8
                      ? 8
                      : 10;
  return Math.ceil(nice * mag);
}
