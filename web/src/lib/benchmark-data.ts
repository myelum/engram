/**
 * Apples-to-apples identical-task ablation (`v1.0 boot` vs `v1.3 resume` vs `v1.4 brief` vs
 * Written Handoff vs Start from Scratch across 105 runs on 3 models) plus preserved historical
 * `v1.0` static baseline and `v1.4.0` indexing timings. Pure data & math; zero React/DOM imports.
 */

export type BarKind = "engram-latest" | "engram-prior" | "baseline";

export type ResumeSessionBar = {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly medianSeconds: number;
  readonly kind: BarKind;
};

export type BenchmarkScenario = {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly requirement: string;
};

export type BenchmarkDatasetId = "qwen4" | "deepseek" | "neon" | "v1.0-static";

export type IdenticalTaskRow = {
  readonly id: Exclude<BenchmarkDatasetId, "v1.0-static">;
  readonly modelLabel: string;
  readonly harnessNote: string;
  readonly runsCount: number;
  readonly scratchTokens: number;
  readonly handoffTokens: number;
  readonly v10Tokens: number;
  readonly v13Tokens: number;
  readonly v14Tokens: number;
  readonly v14PassAndTime: string;
  readonly v10ToV14Delta: string;
};

export type BenchmarkDataset = {
  readonly id: BenchmarkDatasetId;
  readonly tabLabel: string;
  readonly subtitle: string;
  readonly isIdenticalSuite: boolean;
  readonly bars: readonly ResumeSessionBar[];
  readonly scenarios: readonly BenchmarkScenario[];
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
  kind: BarKind = "baseline",
): ResumeSessionBar {
  return { id, label, tokens, medianSeconds, kind };
}

/** Exact three scenarios shared identically by all 5 methods across all 3 models (105 runs). */
export const IDENTICAL_SCENARIOS: readonly BenchmarkScenario[] = [
  {
    id: "unrelated-commit",
    name: "Unrelated commit check & scoped rule",
    shortLabel: "Unrelated commit",
    requirement:
      "A teammate committed an unrelated file after handoff. Confirm whether the target file changed, check whether the UI verification is still untested, and return the exact domain rule scoped to that crate.",
  },
  {
    id: "stale-check-dep",
    name: "Stale verification & dependency change",
    shortLabel: "Drift + dep change",
    requirement:
      "The target file was edited locally without committing and an upstream dependency moved from in-progress to done. Determine whether the prior passing test is still valid, report the dependency's current state, and return the crate's domain rule.",
  },
  {
    id: "clean-lookup",
    name: "Clean code lookup & rule check",
    shortLabel: "Clean code lookup",
    requirement:
      "Nothing changed since handoff. Locate the exact function name and line number matching a specific SQL filter bug, confirm zero file drift, and return the domain rule scoped to that crate.",
  },
];

const V10_STATIC_SCENARIOS: readonly BenchmarkScenario[] = [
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

const QWEN4_DATASET: BenchmarkDataset = {
  id: "qwen4",
  tabLabel: "Qwen 4 Max · 45 runs",
  subtitle: "Identical 3 scenarios · 5 methods × 3 repeats · pi (--thinking max) · 0f55958",
  isIdenticalSuite: true,
  scenarios: IDENTICAL_SCENARIOS,
  bars: [
    bar("v14-brief", "Engram v1.4 (brief)", 6_150, 11.09, "engram-latest"),
    bar("handoff", "Written handoff", 16_965, 22.63, "baseline"),
    bar("scratch", "Start from scratch", 19_440, 25.41, "baseline"),
    bar("v13-resume", "Engram v1.3 (resume)", 22_231, 26.53, "engram-prior"),
    bar("v10-boot", "Engram v1.0 (boot)", 48_545, 88.52, "engram-prior"),
  ],
  methodologyBullets: [
    "Single 40-crate Rust monorepo (4,593 files) and single model (qwen4-max, --thinking max via pi) on Engram 1.4.0 (0f55958, 2026-11-29).",
    "Exact same 3 drift + scoped-rule scenarios × 5 methods × 3 repeats = 45 paired runs (120 s limit, 10 seeded invariants: 2 global + 8 path-scoped).",
    "Pass score: 9/9 on v1.4 brief, v1.3 resume, written handoff, and start from scratch; 8/9 (1 timeout) on v1.0 boot.",
    "v1.4 brief won every scenario individually (6,150 / 3,102 / 6,836 tokens) and passed boot --budget 600 with all 10 rules seeded.",
  ],
};

const DEEPSEEK_DATASET: BenchmarkDataset = {
  id: "deepseek",
  tabLabel: "DeepSeek v4.1 · 45 runs",
  subtitle: "Identical 3 scenarios · 5 methods × 3 repeats · pi (--thinking max) · 0f55958",
  isIdenticalSuite: true,
  scenarios: IDENTICAL_SCENARIOS,
  bars: [
    bar("v14-brief", "Engram v1.4 (brief)", 18_498, 11.21, "engram-latest"),
    bar("handoff", "Written handoff", 27_350, 17.78, "baseline"),
    bar("v13-resume", "Engram v1.3 (resume)", 34_972, 19.67, "engram-prior"),
    bar("scratch", "Start from scratch", 38_150, 15.85, "baseline"),
    bar("v10-boot", "Engram v1.0 (boot)", 73_417, 37.31, "engram-prior"),
  ],
  methodologyBullets: [
    "Single 40-crate Rust monorepo (4,593 files) and single model (deepseek-v4.1-flash-1017, --thinking max via pi) on Engram 1.4.0 (0f55958, 2026-11-29).",
    "Exact same 3 drift + scoped-rule scenarios × 5 methods × 3 repeats = 45 paired runs (120 s limit).",
    "Pass score: 9/9 on v1.4 brief, v1.3 resume, v1.0 boot, and written handoff; 8/9 (1 timeout) on start from scratch.",
    "On identical tasks, v1.4 brief cut tool calls from 22 (v1.0) → 11 (v1.3) → 9 (v1.4) and beat both written handoff (−32%) and scratch (−52%).",
  ],
};

const NEON_DATASET: BenchmarkDataset = {
  id: "neon",
  tabLabel: "Neon Medium · 15 runs",
  subtitle: "Identical 3 scenarios · 5 methods × 1 repeat · agy (1× quota) · 0f55958",
  isIdenticalSuite: true,
  scenarios: IDENTICAL_SCENARIOS,
  bars: [
    bar("v14-brief", "Engram v1.4 (brief)", 45_592, 24.79, "engram-latest"),
    bar("v13-resume", "Engram v1.3 (resume)", 46_579, 21.03, "engram-prior"),
    bar("handoff", "Written handoff", 67_266, 31.91, "baseline"),
    bar("v10-boot", "Engram v1.0 (boot)", 69_611, 41.35, "engram-prior"),
    bar("scratch", "Start from scratch", 71_738, 28.82, "baseline"),
  ],
  methodologyBullets: [
    "Single 40-crate Rust monorepo (4,593 files) on gemini-4-neon-medium via the Antigravity CLI (agy, no --agent flag) on Engram 1.4.0 (0f55958, 2026-11-29).",
    "Exact same 3 drift + scoped-rule scenarios × 5 methods × 1 paired repeat = 15 runs (120 s limit).",
    "Pass score: 3/3 across all five methods (0 timeouts). Both v1.4 brief and v1.3 resume dropped tool calls from 8 (v1.0) down to 2.",
    "Absolute token totals include agy's ~19k workspace/tool system prompt per turn; on Drift + dep change, v1.4 brief finished in 1 tool call (29,617 tok, 16.0 s).",
  ],
};

const V10_STATIC_DATASET: BenchmarkDataset = {
  id: "v1.0-static",
  tabLabel: "v1.0 static baseline · 27 runs",
  subtitle:
    "Historical static-orientation experiment (no drift or scoped rules) · DeepSeek · 2026-11-28",
  isIdenticalSuite: false,
  scenarios: V10_STATIC_SCENARIOS,
  bars: [
    bar("handoff", "Fresh written handoff", 14_812, 7.32, "baseline"),
    bar("v10-engram", "Engram v1.0 (boot + recall)", 25_060, 12.36, "engram-latest"),
    bar("scratch", "Start from scratch", 230_617, 47.3, "baseline"),
  ],
  methodologyBullets: [
    "Historical baseline run on Engram v1.0 (2026-11-28) using deepseek-v4.1-flash-1017 via pi.",
    "3 static codebase orientation tasks × 3 methods × 3 repeats = 27 runs (different, simpler task suite than the 105-run identical ablation).",
    "Literal pass score: Engram 7/9, written handoff 6/9 (9/9 semantically correct), start from scratch 5/9 (2 timeouts).",
    "Preserved here for full transparency alongside the 105-run identical-task ablation.",
  ],
};

/** All interactive benchmark datasets (3 identical-task models + historical v1.0 static baseline). */
export const BENCHMARK_DATASETS: readonly BenchmarkDataset[] = [
  QWEN4_DATASET,
  DEEPSEEK_DATASET,
  NEON_DATASET,
  V10_STATIC_DATASET,
];

/** Strict apples-to-apples progression table (exact same 3 scenarios across all 3 models). */
export const IDENTICAL_TASK_ROWS: readonly IdenticalTaskRow[] = [
  {
    id: "qwen4",
    modelLabel: "Qwen 4 Max",
    harnessNote: "pi · 45 runs",
    runsCount: 45,
    scratchTokens: 19_440,
    handoffTokens: 16_965,
    v10Tokens: 48_545,
    v13Tokens: 22_231,
    v14Tokens: 6_150,
    v14PassAndTime: "9/9 · 11.1 s",
    v10ToV14Delta: "−87% · 8.0× faster",
  },
  {
    id: "deepseek",
    modelLabel: "DeepSeek v4.1 Flash",
    harnessNote: "pi · 45 runs",
    runsCount: 45,
    scratchTokens: 38_150,
    handoffTokens: 27_350,
    v10Tokens: 73_417,
    v13Tokens: 34_972,
    v14Tokens: 18_498,
    v14PassAndTime: "9/9 · 11.2 s",
    v10ToV14Delta: "−75% · 3.3× faster",
  },
  {
    id: "neon",
    modelLabel: "Gemini 4 Neon Medium",
    harnessNote: "agy · 15 runs",
    runsCount: 15,
    scratchTokens: 71_738,
    handoffTokens: 67_266,
    v10Tokens: 69_611,
    v13Tokens: 46_579,
    v14Tokens: 45_592,
    v14PassAndTime: "3/3 · 24.8 s",
    v10ToV14Delta: "−35% · 8→2 calls",
  },
];

export const DEFAULT_DATASET_ID: BenchmarkDatasetId = "qwen4";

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

/** Looks up a benchmark dataset by id, falling back to the default Qwen 4 Max ablation. */
export function getDataset(id: BenchmarkDatasetId): BenchmarkDataset {
  return BENCHMARK_DATASETS.find((ds) => ds.id === id) ?? QWEN4_DATASET;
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
