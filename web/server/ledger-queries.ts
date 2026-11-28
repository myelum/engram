/**
 * Low-level read-only SQLite aggregate queries for Engram ledgers (`engram.db`) and
 * disposable v3 worktree caches (`cache.db`). Every handle runs with `PRAGMA query_only = ON`.
 */

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CacheStats } from "./types.ts";

export type DiscoveredProject = {
  readonly dirHash: string;
  readonly dirPath: string;
  readonly dbPath: string;
};

export type LedgerAggregateRow = {
  readonly headHash: Uint8Array;
  readonly headSeq: number;
  readonly headAt: number;
  readonly epoch: number;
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
};

type SnapshotHeadRow = {
  hash: Uint8Array;
  seq: number;
  at: number;
  active_memory_set: Uint8Array;
  ticket_set: Uint8Array;
  edge_set: Uint8Array;
};

type TicketStatusRow = {
  logical_id: string;
  kind: string;
  status: string | null;
};

/** Opens an existing SQLite database strictly read-only with `query_only` and `busy_timeout`. */
export function openReadOnlyDb(dbPath: string, busyTimeoutMs = 250): Database {
  const db = new Database(dbPath, { readonly: true });
  db.exec(`PRAGMA query_only = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
  return db;
}

/** Returns file size in bytes, or `0` when missing or unreadable. */
export function safeFileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function extractBucketHashes(
  db: Database,
  table: "ticket_set_roots" | "active_memory_set_roots",
  rootHash: Uint8Array,
): Uint8Array[] {
  const row = db
    .query<{ buckets: Uint8Array }, [Uint8Array]>(
      `SELECT buckets FROM ${table} WHERE root_hash = ?`,
    )
    .get(rootHash);
  if (row?.buckets.length !== 1024) return [];
  const buckets: Uint8Array[] = [];
  for (let i = 0; i < 32; i += 1) {
    buckets.push(row.buckets.slice(i * 32, (i + 1) * 32));
  }
  return buckets;
}

/** Discovers all hashed project directories containing an `engram.db` ledger. */
export function discoverProjectDirs(dataDir: string): DiscoveredProject[] {
  const projectsRoot = join(dataDir, "projects");
  if (!existsSync(projectsRoot)) return [];
  let entries: string[];
  try {
    entries = readdirSync(projectsRoot);
  } catch {
    return [];
  }
  const out: DiscoveredProject[] = [];
  for (const dirHash of entries.sort()) {
    if (!/^[a-f0-9]{16,128}$/i.test(dirHash)) continue;
    const dirPath = join(projectsRoot, dirHash);
    const dbPath = join(dirPath, "engram.db");
    if (existsSync(dbPath)) {
      out.push({ dirHash, dirPath, dbPath });
    }
  }
  return out;
}

/** Queries strictly numeric aggregate counters + HEAD hash from one `engram.db` ledger. */
export function queryLedgerAggregates(dbPath: string, nowSecs: number): LedgerAggregateRow | null {
  let db: Database | null = null;
  try {
    db = openReadOnlyDb(dbPath, 250);
    const headRow = db
      .query<SnapshotHeadRow, []>(
        "SELECT hash, seq, at, active_memory_set, ticket_set, edge_set FROM snapshots ORDER BY seq DESC LIMIT 1",
      )
      .get();
    if (!headRow) return null;

    const rootCountRow = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM roots").get();
    const epochRow = db
      .query<{ current_epoch: number }, []>(
        "SELECT current_epoch FROM lease_state WHERE singleton = 1",
      )
      .get();
    const epoch = epochRow?.current_epoch ?? 1;

    const ticketBuckets = extractBucketHashes(db, "ticket_set_roots", headRow.ticket_set);
    const ticketRows: TicketStatusRow[] =
      ticketBuckets.length > 0
        ? db
            .query<TicketStatusRow, Uint8Array[]>(
              `SELECT m.logical_id, r.kind, r.status
               FROM ticket_bucket_members m
               JOIN ticket_rev r ON r.rev = m.rev
               WHERE m.bucket_hash IN (${ticketBuckets.map(() => "?").join(",")})`,
            )
            .all(...ticketBuckets)
        : [];

    const blockedSet = new Set(
      db
        .query<{ story: string }, [Uint8Array, Uint8Array]>(
          "SELECT story FROM blocked_stories WHERE ticket_set = ? AND edge_set = ?",
        )
        .all(headRow.ticket_set, headRow.edge_set)
        .map((r) => r.story),
    );

    let epics = 0;
    let stories = 0;
    let ready = 0;
    let doing = 0;
    let blocked = 0;
    let done = 0;
    for (const row of ticketRows) {
      if (row.kind === "epic") {
        epics += 1;
        continue;
      }
      if (row.kind !== "story") continue;
      stories += 1;
      if (row.status === "done") done += 1;
      else if (row.status === "doing") doing += 1;
      else if (blockedSet.has(row.logical_id)) blocked += 1;
      else ready += 1;
    }

    const memBuckets = extractBucketHashes(
      db,
      "active_memory_set_roots",
      headRow.active_memory_set,
    );
    let memories = 0;
    let pinnedMemories = 0;
    if (memBuckets.length > 0) {
      const memRow = db
        .query<{ total: number; pinned: number }, Uint8Array[]>(
          `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN r.pinned = 1 THEN 1 ELSE 0 END), 0) AS pinned
           FROM active_memory_bucket_members m
           JOIN memory_rev r ON r.rev = m.rev
           WHERE m.bucket_hash IN (${memBuckets.map(() => "?").join(",")})`,
        )
        .get(...memBuckets);
      memories = memRow?.total ?? 0;
      pinnedMemories = memRow?.pinned ?? 0;
    }

    const activeClaimsRow = db
      .query<{ c: number }, [number, number]>(
        "SELECT COUNT(*) AS c FROM claim_heads WHERE epoch = ? AND expires_at > ?",
      )
      .get(epoch, nowSecs);

    let openHandoffs = 0;
    try {
      const handoffRow = db
        .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM handoffs WHERE resolved_at IS NULL")
        .get();
      openHandoffs = handoffRow?.c ?? 0;
    } catch {
      openHandoffs = 0;
    }

    return {
      headHash: headRow.hash,
      headSeq: headRow.seq,
      headAt: headRow.at,
      epoch,
      worktrees: Math.max(1, rootCountRow?.c ?? 1),
      epics,
      stories,
      ready,
      doing,
      blocked,
      done,
      activeClaims: activeClaimsRow?.c ?? 0,
      openHandoffs,
      memories,
      pinnedMemories,
    };
  } finally {
    db?.close();
  }
}

/** Reads aggregate file, symbol, and byte stats across sibling `worktrees/<id>/cache.db` files. */
export function readWorktreeCacheStats(projectDir: string): CacheStats | null {
  const worktreesDir = join(projectDir, "worktrees");
  if (!existsSync(worktreesDir)) return null;

  let files = 0;
  let symbols = 0;
  let callSites = 0;
  let bytes = 0;
  let formatVersion = 0;
  let worktreeCaches = 0;

  let entries: string[];
  try {
    entries = readdirSync(worktreesDir);
  } catch {
    return null;
  }

  for (const wtDir of entries) {
    const cachePath = join(worktreesDir, wtDir, "cache.db");
    if (!existsSync(cachePath)) continue;
    bytes += safeFileSize(cachePath) + safeFileSize(`${cachePath}-wal`);
    let db: Database | null = null;
    try {
      db = openReadOnlyDb(cachePath, 100);
      const verRow = db.query<{ user_version: number }, []>("PRAGMA user_version").get();
      formatVersion = Math.max(formatVersion, verRow?.user_version ?? 0);
      const fileCount = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM files").get();
      const symCount = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM symbols").get();
      let callCount = 0;
      try {
        const callRow = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM call_sites").get();
        callCount = callRow?.c ?? 0;
      } catch {
        callCount = 0;
      }
      files += fileCount?.c ?? 0;
      symbols += symCount?.c ?? 0;
      callSites += callCount;
      worktreeCaches += 1;
    } catch {
      // Skip cache currently being rebuilt by Engram; never block overview telemetry.
    } finally {
      db?.close();
    }
  }

  if (worktreeCaches === 0) return null;
  return { files, symbols, callSites, bytes, formatVersion, worktreeCaches };
}
