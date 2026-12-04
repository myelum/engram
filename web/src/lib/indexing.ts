/** Indexing and brief latency timings measured on Engram 1.4.0 (`0f55958`, 2026-11-29). */

export type IndexingRow = {
  readonly id: string;
  readonly operation: string;
  readonly time: string;
};

export const INDEXING_ROWS: readonly IndexingRow[] = [
  { id: "first-index", operation: "First index, empty Engram cache", time: "5.88 s" },
  { id: "repeat-index", operation: "Repeat index, unchanged checkout", time: "0.47 s median" },
  {
    id: "brief-latency",
    operation: "Scoped story brief (engram brief --story ID)",
    time: "31.0 ms median",
  },
];
