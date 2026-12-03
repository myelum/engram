/**
 * Safe public read-only API contract types between the Bun Engram server and static showcase page.
 * Strictly aggregate telemetry + latest snapshot hash; never exposes raw host paths,
 * private ticket titles, commit messages, emails, or credentials.
 */

export type MemoryKind = "invariant" | "decision" | "blocker" | "finding" | "file";

export type CacheStats = {
  readonly files: number;
  readonly symbols: number;
  readonly callSites: number;
  readonly bytes: number;
  readonly formatVersion: number;
  readonly worktreeCaches: number;
};

export type OverviewTotals = {
  readonly projects: number;
  readonly worktrees: number;
  readonly epics: number;
  readonly stories: number;
  readonly ready: number;
  readonly doing: number;
  readonly blocked: number;
  readonly done: number;
  readonly activeClaims: number;
  readonly openHandoffs: number;
  readonly memories: number;
  readonly pinnedMemories: number;
  readonly indexedFiles: number;
  readonly indexedSymbols: number;
  readonly indexedCallSites: number;
  readonly cacheBytes: number;
  readonly ledgerBytes: number;
  readonly cacheFormatVersion: number;
};

export type OverviewPayload = {
  readonly serverTime: number;
  readonly latestSnapshotShort: string | null;
  readonly latestSnapshotSeq: number;
  readonly latestSnapshotAt: number | null;
  readonly latestEpoch: number;
  readonly totals: OverviewTotals;
};
