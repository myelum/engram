/**
 * Measured resume-experiment and indexing data for the Benchmarks section (`#benchmarks`).
 * All numbers come from the same 2026-11-29 run on Engram 1.3.0 (`4a28ecc`).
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

/** Primary comparison ordered ascending by median session prompt tokens (27-run v1.3 experiment). */
export const RESUME_SESSION_BARS: readonly ResumeSessionBar[] = [
  {
    id: "engram-cli",
    label: "Engram CLI (resume)",
    tokens: 10_479,
    medianSeconds: 9.1,
    isEngram: true,
  },
  {
    id: "from-scratch",
    label: "Start from scratch",
    tokens: 45_313,
    medianSeconds: 22.48,
    isEngram: false,
  },
  {
    id: "written-handoff",
    label: "Written handoff",
    tokens: 52_096,
    medianSeconds: 23.71,
    isEngram: false,
  },
];

export const MEDIAN_TIME_SUMMARY =
  "Median time to answer: 9.10 s with Engram, 22.48 s from scratch, 23.71 s with a written handoff.";

/** Indexing timings measured in the same 2026-11-29 run on Engram 1.3.0 (`4a28ecc`). */
export const INDEXING_ROWS: readonly IndexingRow[] = [
  {
    id: "first-index",
    operation: "First index, empty Engram cache",
    time: "6.09 s",
  },
  {
    id: "repeat-index",
    operation: "Repeat index, unchanged checkout",
    time: "0.48 s median",
  },
];

export const INDEXING_CAPTION =
  "Engram 1.3.0 (4a28ecc) · 4,593 indexed files · 7 warm runs, 0.48–0.49 s · resume median 31.2 ms · Measured 2026-11-29.";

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
