/**
 * End-to-end Rust coding & verification (`cargo test` + `clippy -- -D warnings` + hidden spec test)
 * benchmark dataset across 30 real coding runs on 3 models (DeepSeek v4.1 Flash, Qwen 4 Max,
 * Gemini 4 Neon Medium). Pure data & helpers; zero React or DOM imports.
 */

import type { BenchmarkScenario, ResumeSessionBar } from "./benchmark-data.ts";

export type CodingModelId = "deepseek" | "qwen4" | "neon";

export type CodingModelDataset = {
  readonly id: CodingModelId;
  readonly tabLabel: string;
  readonly modelLabel: string;
  readonly harnessNote: string;
  readonly subtitle: string;
  readonly runsCount: number;
  readonly bars: readonly ResumeSessionBar[];
  readonly engramTokens: number;
  readonly engramPassText: string;
  readonly engramWallSeconds: number;
  readonly handoffTokens: number;
  readonly handoffPassText: string;
  readonly scratchTokens: number;
  readonly scratchTokensNote?: string;
  readonly scratchPassText: string;
  readonly methodologyBullets: readonly string[];
};

function codingBar(
  id: string,
  label: string,
  tokens: number,
  medianSeconds: number,
  isEngram = false,
): ResumeSessionBar {
  return {
    id,
    label,
    tokens,
    medianSeconds,
    kind: isEngram ? "engram-latest" : "baseline",
  };
}

/** Generalized descriptions of the 2 real Rust coding bugs edited & verified by all 3 models. */
export const CODING_SCENARIOS: readonly BenchmarkScenario[] = [
  {
    id: "sqlite-filter-fix",
    name: "SQLite internal table filter fix",
    shortLabel: "SQLite filter",
    requirement:
      "Fix a Rust SQLite table-listing query that uses an unescaped LIKE wildcard and hides legitimate user tables starting with `sqlite`. Follow the crate's scoped rule, add a regression test, and pass `cargo test` and strict `clippy`.",
  },
  {
    id: "utf8-boundary-fix",
    name: "UTF-8 char-boundary truncation fix",
    shortLabel: "UTF-8 truncation",
    requirement:
      "Fix oversized text-cell preview truncation that slices raw bytes at 64 KiB and splits multi-byte UTF-8 characters (injecting U+FFFD). Truncate cleanly on a char boundary while preserving the exact byte-count suffix, add a regression test, and pass `cargo test` and `clippy`.",
  },
];

const DEEPSEEK_CODING: CodingModelDataset = {
  id: "deepseek",
  tabLabel: "DeepSeek v4.1 · 12 runs",
  modelLabel: "DeepSeek v4.1 Flash",
  harnessNote: "pi · 12 runs",
  subtitle:
    "2 real Rust bugs × 3 methods × 2 repeats · cargo test + clippy + hidden spec · 0f55958",
  runsCount: 12,
  engramTokens: 171_395,
  engramPassText: "4/4 · 68.7 s",
  engramWallSeconds: 68.66,
  handoffTokens: 381_315,
  handoffPassText: "4/4 · 114.2 s",
  scratchTokens: 370_566,
  scratchPassText: "4/4 · 94.3 s",
  bars: [
    codingBar("engram-v14", "Engram v1.4 (brief)", 171_395, 68.66, true),
    codingBar("scratch", "Start from scratch", 370_566, 94.3),
    codingBar("handoff", "Written handoff", 381_315, 114.23),
  ],
  methodologyBullets: [
    "Real code edits in an isolated 40-crate Rust monorepo (pre-warmed isolated CARGO_TARGET_DIR, 240 s limit, deepseek-v4.1-flash-1017 --thinking max via pi).",
    "2 real bugs × 3 methods × 2 repeats = 12 coding runs. Every run was independently graded after the agent exited.",
    "Independent gate: existing + new `cargo test`, `cargo clippy --all-targets -- -D warnings`, a hidden specification integration test injected post-run, and a `git diff` check requiring a new `#[test]`.",
    "All 12/12 runs passed every check; Engram won both bugs individually (SQLite filter: 104k vs 224k/459k; UTF-8 truncation: 313k vs 368k/536k).",
  ],
};

const QWEN4_CODING: CodingModelDataset = {
  id: "qwen4",
  tabLabel: "Qwen 4 Max · 12 runs",
  modelLabel: "Qwen 4 Max",
  harnessNote: "pi · 12 runs",
  subtitle:
    "2 real Rust bugs × 3 methods × 2 repeats · cargo test + clippy + hidden spec · 0f55958",
  runsCount: 12,
  engramTokens: 212_141,
  engramPassText: "3/4 · 136.5 s",
  engramWallSeconds: 136.5,
  handoffTokens: 237_265,
  handoffPassText: "4/4 · 160.3 s",
  scratchTokens: 421_073,
  scratchPassText: "2/4 · 197.5 s",
  bars: [
    codingBar("engram-v14", "Engram v1.4 (brief)", 212_141, 136.5, true),
    codingBar("handoff", "Written handoff", 237_265, 160.33),
    codingBar("scratch", "Start from scratch", 421_073, 197.52),
  ],
  methodologyBullets: [
    "Real code edits on qwen4-max (--thinking max via pi) with pre-warmed isolated CARGO_TARGET_DIR and 240 s wall timeout.",
    "2 real bugs × 3 methods × 2 repeats = 12 coding runs with identical post-run verification (`cargo test`, `clippy -D warnings`, hidden spec test, regression test in diff).",
    "Pass rates: Written handoff 4/4 (0 timeouts), Engram v1.4 3/4 (1 timeout on UTF-8 truncation), Start from scratch 2/4 (2 timeouts on UTF-8 truncation).",
    "On the SQLite filter bug, Engram passed 2/2 with 144k median tokens / 98 s vs 177k / 119 s (handoff) and 253k / 139 s (scratch).",
  ],
};

const NEON_CODING: CodingModelDataset = {
  id: "neon",
  tabLabel: "Neon Medium · 6 runs",
  modelLabel: "Gemini 4 Neon Medium",
  harnessNote: "agy · 6 runs",
  subtitle:
    "2 real Rust bugs × 3 methods × 1 repeat · agy (1× quota) · cargo test + clippy + hidden spec",
  runsCount: 6,
  engramTokens: 294_481,
  engramPassText: "2/2 · 104.0 s",
  engramWallSeconds: 104.0,
  handoffTokens: 404_913,
  handoffPassText: "2/2 · 133.8 s",
  scratchTokens: 310_921,
  scratchTokensNote:
    "1 passing run only (UTF-8 run timed out at 180 s before reporting final tokens)",
  scratchPassText: "1/2 · 140.8 s",
  bars: [
    codingBar("engram-v14", "Engram v1.4 (brief)", 294_481, 104.0, true),
    codingBar("scratch", "Start from scratch (1/2 pass*)", 310_921, 140.81),
    codingBar("handoff", "Written handoff", 404_913, 133.78),
  ],
  methodologyBullets: [
    "Real code edits on gemini-4-neon-medium via the Antigravity CLI (agy, no --agent flag, pre-warmed isolated CARGO_TARGET_DIR).",
    "2 real bugs × 3 methods × 1 paired repeat = 6 runs with identical independent verification (`cargo test`, `clippy -D warnings`, hidden spec test, new `#[test]`).",
    "Pass rates: Engram v1.4 2/2 (0 timeouts), Written handoff 2/2 (0 timeouts), Start from scratch 1/2 (timed out on UTF-8 truncation at 180 s with 27 calls).",
    "*Note: agy omits final token totals on killed timeouts, so the Scratch token figure (310,921) reflects its single completed SQLite filter run (vs Engram's 218,185 on that same bug).",
  ],
};

export const CODING_DATASETS: readonly CodingModelDataset[] = [
  DEEPSEEK_CODING,
  QWEN4_CODING,
  NEON_CODING,
];

export const DEFAULT_CODING_MODEL_ID: CodingModelId = "deepseek";

/** Looks up a coding benchmark dataset by model id, falling back to DeepSeek v4.1 Flash. */
export function getCodingDataset(id: CodingModelId): CodingModelDataset {
  return CODING_DATASETS.find((ds) => ds.id === id) ?? DEEPSEEK_CODING;
}
