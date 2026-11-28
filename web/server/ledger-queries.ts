/**
 * Low-level read-only SQLite query layer for Engram v2 ledgers (`engram.db`) and
 * disposable v3 worktree caches (`cache.db`). Every handle runs with `PRAGMA query_only = ON`.
 */

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CacheStats } from "./types.ts";

export type ProjectRow = {
  project_id: string;
  created_at: number;
  storage_cap_bytes: number;
};

export type RootRow = {
  root_id: string;
  root_path: string;
  registered_at: number;
};

export type SnapshotRow = {
  hash: Uint8Array;
  seq: number;
  at: number;
  actor: string;
  message: string;
  active_memory_set: Uint8Array;
  ticket_set: Uint8Array;
  edge_set: Uint8Array;
};

export type SnapshotBriefRow = {
  hash: Uint8Array;
  seq: number;
  at: number;
  actor: string;
  message: string;
};

export type TicketJoinRow = {
  logical_id: string;
  kind: string;
  epic: string | null;
  title: string;
  priority: number | null;
  owner: string | null;
  acceptance: string | null;
  status: string | null;
};

export type EdgeRow = {
  story: string;
  requires: string;
};

export type MemoryJoinRow = {
  logical_id: string;
  kind: string;
  story: string | null;
  pinned: number;
  last_touch: number;
  origin: string;
  verification_status: string;
  evidence_path: string | null;
  evidence_symbol: string | null;
  text: string;
};

export type ClaimHeadRow = {
  epoch: number;
  story: string;
  claim_id: number;
  run: string;
  turn: string;
  session: string;
  harness: string;
  model: string;
  worktree: string;
  lease_mode: string;
  last_heartbeat_at: number;
  expires_at: number;
  beat_seq: number;
  last_beat_model: string | null;
};

export type ActivityRow = {
  event_id: number;
  kind: string;
  at: number;
  snapshot: Uint8Array;
  story: string | null;
  epoch: number;
  claim_id: number | null;
  run: string | null;
  turn: string | null;
  harness: string | null;
  model: string | null;
  worktree: string | null;
  expires_at: number | null;
  beat_count: number | null;
};

export type HandoffRow = {
  handoff_id: number;
  created_at: number;
  snapshot: Uint8Array;
  epoch: number;
  story: string | null;
  branch: string | null;
  harness: string | null;
  model: string | null;
  token_count: number | null;
  summary: string;
  completed_json: string;
  next_steps_json: string;
  touched_files_json: string;
  open_questions_json: string;
  verification: string | null;
  notes: string | null;
  supersedes_id: number | null;
  resolved_at: number | null;
};

export type DiscoveredProject = {
  readonly dirHash: string;
  readonly dirPath: string;
  readonly dbPath: string;
};

export type RawLedgerBundle = {
  readonly projectRow: ProjectRow;
  readonly headRow: SnapshotRow;
  readonly rootRows: readonly RootRow[];
  readonly epoch: number;
  readonly snapRows: readonly SnapshotBriefRow[];
  readonly ticketRows: readonly TicketJoinRow[];
  readonly edgeRows: readonly EdgeRow[];
  readonly blockedStories: ReadonlySet<string>;
  readonly memoryRows: readonly MemoryJoinRow[];
  readonly claimRows: readonly ClaimHeadRow[];
  readonly activityRows: readonly ActivityRow[];
  readonly handoffRows: readonly HandoffRow[];
};

/** Opens an existing SQLite database strictly read-only with `query_only` and `busy_timeout`. */
export function openReadOnlyDb(dbPath: string, busyTimeoutMs = 250): Database {
  const db = new Database(dbPath, { readonly: true });
  db.exec(`PRAGMA query_only = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
  return db;
}

/** Returns file size in bytes, or `0` when missing/unreadable. */
export function safeFileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function extractBucketHashes(
  db: Database,
  table: "ticket_set_roots" | "edge_set_roots" | "active_memory_set_roots",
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

/** Queries HEAD snapshot sets, active claims, activity log, and handoffs from `engram.db`. */
export function queryLedgerBundle(dbPath: string, nowSecs: number): RawLedgerBundle | null {
  let db: Database | null = null;
  try {
    db = openReadOnlyDb(dbPath, 250);
    const projectRow = db
      .query<ProjectRow, []>(
        "SELECT project_id, created_at, storage_cap_bytes FROM project WHERE singleton = 1",
      )
      .get();
    const headRow = db
      .query<SnapshotRow, []>(
        "SELECT hash, seq, at, actor, message, active_memory_set, ticket_set, edge_set FROM snapshots ORDER BY seq DESC LIMIT 1",
      )
      .get();
    if (!projectRow || !headRow) return null;

    const rootRows = db
      .query<RootRow, []>(
        "SELECT root_id, root_path, registered_at FROM roots ORDER BY registered_at ASC, root_id ASC",
      )
      .all();

    const epochRow = db
      .query<{ current_epoch: number }, []>(
        "SELECT current_epoch FROM lease_state WHERE singleton = 1",
      )
      .get();
    const epoch = epochRow?.current_epoch ?? 1;

    const snapRows = db
      .query<SnapshotBriefRow, []>(
        "SELECT hash, seq, at, actor, message FROM snapshots ORDER BY seq DESC LIMIT 14",
      )
      .all();

    const ticketBuckets = extractBucketHashes(db, "ticket_set_roots", headRow.ticket_set);
    const ticketRows: TicketJoinRow[] =
      ticketBuckets.length > 0
        ? db
            .query<TicketJoinRow, Uint8Array[]>(
              `SELECT m.logical_id, r.kind, r.epic, r.title, r.priority, r.owner, r.acceptance, r.status
               FROM ticket_bucket_members m
               JOIN ticket_rev r ON r.rev = m.rev
               WHERE m.bucket_hash IN (${ticketBuckets.map(() => "?").join(",")})`,
            )
            .all(...ticketBuckets)
        : [];

    const edgeBuckets = extractBucketHashes(db, "edge_set_roots", headRow.edge_set);
    const edgeRows: EdgeRow[] =
      edgeBuckets.length > 0
        ? db
            .query<EdgeRow, Uint8Array[]>(
              `SELECT story, requires
               FROM edge_bucket_members
               WHERE bucket_hash IN (${edgeBuckets.map(() => "?").join(",")})
               ORDER BY story ASC, requires ASC`,
            )
            .all(...edgeBuckets)
        : [];

    const blockedRows = db
      .query<{ story: string }, [Uint8Array, Uint8Array]>(
        "SELECT story FROM blocked_stories WHERE ticket_set = ? AND edge_set = ?",
      )
      .all(headRow.ticket_set, headRow.edge_set);

    const memBuckets = extractBucketHashes(
      db,
      "active_memory_set_roots",
      headRow.active_memory_set,
    );
    const memoryRows: MemoryJoinRow[] =
      memBuckets.length > 0
        ? db
            .query<MemoryJoinRow, Uint8Array[]>(
              `SELECT m.logical_id, r.kind, r.story, r.pinned, r.last_touch, r.origin,
                      r.verification_status, r.evidence_path, r.evidence_symbol, t.text
               FROM active_memory_bucket_members m
               JOIN memory_rev r ON r.rev = m.rev
               JOIN memory_text t ON t.text_id = r.text_id
               WHERE m.bucket_hash IN (${memBuckets.map(() => "?").join(",")})`,
            )
            .all(...memBuckets)
        : [];

    const claimRows = db
      .query<ClaimHeadRow, [number, number]>(
        `SELECT epoch, story, claim_id, run, turn, session, harness, model, worktree,
                lease_mode, last_heartbeat_at, expires_at, beat_seq, last_beat_model
         FROM claim_heads
         WHERE epoch = ? AND expires_at > ?
         ORDER BY last_heartbeat_at DESC, story ASC`,
      )
      .all(epoch, nowSecs);

    const activityRows = db
      .query<ActivityRow, []>(
        `SELECT event_id, kind, at, snapshot, story, epoch, claim_id, run, turn,
                harness, model, worktree, expires_at, beat_count
         FROM activity_events
         ORDER BY event_id DESC
         LIMIT 25`,
      )
      .all();

    let handoffRows: HandoffRow[] = [];
    try {
      const handoffCols = db.query<{ name: string }, []>("PRAGMA table_info(handoffs)").all();
      const hasNotesCol = handoffCols.some((col) => col.name === "notes");
      const notesSelect = hasNotesCol ? "notes" : "NULL AS notes";
      handoffRows = db
        .query<HandoffRow, []>(
          `SELECT handoff_id, created_at, snapshot, epoch, story, branch, harness, model,
                  token_count, summary, completed_json, next_steps_json, touched_files_json,
                  open_questions_json, verification, ${notesSelect}, supersedes_id, resolved_at
           FROM handoffs
           ORDER BY handoff_id DESC
           LIMIT 15`,
        )
        .all();
    } catch {
      handoffRows = [];
    }

    return {
      projectRow,
      headRow,
      rootRows,
      epoch,
      snapRows,
      ticketRows,
      edgeRows,
      blockedStories: new Set(blockedRows.map((r) => r.story)),
      memoryRows,
      claimRows,
      activityRows,
      handoffRows,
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
      // Skip cache currently being rebuilt by Engram; never block ledger reads.
    } finally {
      db?.close();
    }
  }

  if (worktreeCaches === 0) return null;
  return { files, symbols, callSites, bytes, formatVersion, worktreeCaches };
}
