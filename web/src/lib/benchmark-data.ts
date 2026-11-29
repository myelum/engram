/**
 * Measured resume-experiment and indexing data for the Benchmarks section (`#benchmarks`).
 * Pure data and 0-based linear scale helpers; zero React or DOM imports.
 */

export type ResumeSessionBar = {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly medianSeconds: number;
  readonly isEngram: boolean;
};

export type IndexingRow = {
  readonly id: string;
  readonly operation: string;
  readonly time: string;
};

export const BENCHMARK_REPORT_URL =
  "https://github.com/trykA123/engram/blob/main/docs/BENCHMARK-REPORT.md";

/** Primary comparison ordered ascending by median session prompt tokens (27-run experiment). */
export const RESUME_SESSION_BARS: readonly ResumeSessionBar[] = [
  {
    id: "written-handoff",
    label: "Fresh written handoff",
    tokens: 14_812,
    medianSeconds: 7.32,
    isEngram: false,
  },
  {
    id: "engram-cli",
    label: "Engram CLI",
    tokens: 25_060,
    medianSeconds: 12.36,
    isEngram: true,
  },
  {
    id: "from-scratch",
    label: "Start from scratch",
    tokens: 230_617,
    medianSeconds: 47.3,
    isEngram: false,
  },
];

export const MEDIAN_TIME_SUMMARY =
  "Median time to answer: 7.32 s with a written handoff, 12.36 s with Engram, 47.30 s from scratch.";

/** Indexing timings measured on an isolated copy of the 40-crate Rust monorepo (2026-11-29). */
export const INDEXING_ROWS: readonly IndexingRow[] = [
  {
    id: "first-index",
    operation: "First index, empty Engram cache",
    time: "6.42 s",
  },
  {
    id: "repeat-index",
    operation: "Repeat index, unchanged checkout",
    time: "0.60 s median",
  },
];

export const INDEXING_CAPTION =
  "Engram 1.2.0 · 4,593 indexed files · 7 warm runs, 0.59–0.62 s · Measured 2026-11-29 (commit b9b0e7a).";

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
