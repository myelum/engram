/**
 * Safe public telemetry assembly for Engram's product showcase (`/api/overview`, `/api/health`).
 * Emits strictly numeric aggregates and a short Merkle snapshot hash — zero paths, emails,
 * ticket titles, commit messages, or secrets.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  discoverProjectDirs,
  queryLedgerAggregates,
  readWorktreeCacheStats,
  safeFileSize,
} from "./ledger-queries.ts";
import { bytesToHex } from "./sanitize.ts";
import type { OverviewPayload } from "./types.ts";

/** Reads strictly safe aggregate telemetry across all discovered local Engram ledgers. */
export function readPublicOverview(
  dataDir: string,
  nowSecs = Math.floor(Date.now() / 1000),
): OverviewPayload {
  const dirs = discoverProjectDirs(dataDir);

  let projects = 0;
  let worktrees = 0;
  let epics = 0;
  let stories = 0;
  let ready = 0;
  let doing = 0;
  let blocked = 0;
  let done = 0;
  let activeClaims = 0;
  let openHandoffs = 0;
  let memories = 0;
  let pinnedMemories = 0;
  let indexedFiles = 0;
  let indexedSymbols = 0;
  let indexedCallSites = 0;
  let cacheBytes = 0;
  let ledgerBytes = 0;
  let cacheFormatVersion = 0;

  let latestSnapshotShort: string | null = null;
  let latestSnapshotSeq = 0;
  let latestSnapshotAt: number | null = null;
  let latestEpoch = 1;

  for (const discovered of dirs) {
    try {
      const agg = queryLedgerAggregates(discovered.dbPath, nowSecs);
      if (!agg) continue;

      projects += 1;
      worktrees += agg.worktrees;
      epics += agg.epics;
      stories += agg.stories;
      ready += agg.ready;
      doing += agg.doing;
      blocked += agg.blocked;
      done += agg.done;
      activeClaims += agg.activeClaims;
      openHandoffs += agg.openHandoffs;
      memories += agg.memories;
      pinnedMemories += agg.pinnedMemories;
      ledgerBytes += safeFileSize(discovered.dbPath) + safeFileSize(`${discovered.dbPath}-wal`);

      if (latestSnapshotAt === null || agg.headAt > latestSnapshotAt) {
        latestSnapshotAt = agg.headAt;
        latestSnapshotShort = bytesToHex(agg.headHash).slice(0, 8);
        latestSnapshotSeq = agg.headSeq;
        latestEpoch = agg.epoch;
      }

      const cache = readWorktreeCacheStats(discovered.dirPath);
      if (cache) {
        indexedFiles += cache.files;
        indexedSymbols += cache.symbols;
        indexedCallSites += cache.callSites;
        cacheBytes += cache.bytes;
        cacheFormatVersion = Math.max(cacheFormatVersion, cache.formatVersion);
      }
    } catch (err) {
      console.error(`engram-reader failed ledger=${discovered.dirHash.slice(0, 8)}`, err);
    }
  }

  return {
    serverTime: nowSecs,
    latestSnapshotShort,
    latestSnapshotSeq,
    latestSnapshotAt,
    latestEpoch,
    totals: {
      projects,
      worktrees,
      epics,
      stories,
      ready,
      doing,
      blocked,
      done,
      activeClaims,
      openHandoffs,
      memories,
      pinnedMemories,
      indexedFiles,
      indexedSymbols,
      indexedCallSites,
      cacheBytes,
      ledgerBytes,
      cacheFormatVersion,
    },
  };
}

/** Checks whether the configured Engram data directory is readable. */
export function checkDataDirHealth(dataDir: string): { ok: boolean; projectCount: number } {
  const projectsRoot = join(dataDir, "projects");
  if (!existsSync(projectsRoot)) {
    return { ok: existsSync(dataDir), projectCount: 0 };
  }
  return { ok: true, projectCount: discoverProjectDirs(dataDir).length };
}
