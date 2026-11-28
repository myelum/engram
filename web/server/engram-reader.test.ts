/**
 * Integration and unit tests for the read-only public Engram aggregate reader, sanitizer,
 * deterministic heat math, and hardened HTTP API (`/api/overview`, `/api/health`).
 */

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPublicOverview } from "./engram-reader.ts";
import { createEngramServer } from "./index.ts";
import {
  computeHeat,
  deriveProjectLabel,
  deriveWorktreeLabel,
  sanitizeRepoPath,
  sanitizeText,
} from "./sanitize.ts";
import type { OverviewPayload } from "./types.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function hash32(label: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(label).digest());
}

function makeBucketBlob(firstBucket: Uint8Array): Uint8Array {
  const out = new Uint8Array(1024);
  const empty = hash32("empty-bucket");
  for (let i = 0; i < 32; i += 1) {
    out.set(i === 0 ? firstBucket : empty, i * 32);
  }
  return out;
}

function seedFixtureLedger(nowSecs: number): {
  dataDir: string;
  distDir: string;
  dbPath: string;
} {
  const root = mkdtempSync(join(tmpdir(), "engram-web-test-"));
  tempDirs.push(root);
  const dataDir = join(root, "data");
  const distDir = join(root, "dist");
  const dirHash = "00b779f204dd298ae0c4348cd6dd85e08f41e659f32659a634de3418d98b0fb2";
  const projDir = join(dataDir, "projects", dirHash);
  const wtDir = join(projDir, "worktrees", "wt-e7586f078ba33df8");
  mkdirSync(wtDir, { recursive: true });
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, "index.html"), "<!doctype html><html><body>Engram</body></html>");

  const dbPath = join(projDir, "engram.db");
  const db = new Database(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE project (singleton INTEGER PRIMARY KEY, project_id TEXT NOT NULL, created_at INTEGER NOT NULL, storage_cap_bytes INTEGER NOT NULL) STRICT;
    CREATE TABLE roots (root_id TEXT PRIMARY KEY, root_path TEXT NOT NULL UNIQUE, fs_identity TEXT NOT NULL, registered_at INTEGER NOT NULL) STRICT;
    CREATE TABLE memory_text (text_id INTEGER PRIMARY KEY, text_hash BLOB NOT NULL UNIQUE, text TEXT NOT NULL) STRICT;
    CREATE TABLE memory_rev (rev BLOB PRIMARY KEY, logical_id TEXT NOT NULL, kind TEXT NOT NULL, text_id INTEGER NOT NULL, story TEXT, archived INTEGER NOT NULL, pinned INTEGER NOT NULL, last_touch INTEGER NOT NULL, origin TEXT NOT NULL, verification_status TEXT NOT NULL, evidence_path TEXT, evidence_symbol TEXT, evidence_blob TEXT, supersedes_json TEXT NOT NULL, contradicts_json TEXT NOT NULL) STRICT;
    CREATE TABLE ticket_rev (rev BLOB PRIMARY KEY, logical_id TEXT NOT NULL, kind TEXT NOT NULL, epic TEXT, title TEXT NOT NULL, priority INTEGER, owner TEXT, acceptance TEXT, status TEXT) STRICT;
    CREATE TABLE active_memory_set_roots (root_hash BLOB PRIMARY KEY, buckets BLOB NOT NULL) STRICT;
    CREATE TABLE active_memory_buckets (bucket_hash BLOB PRIMARY KEY, bucket_idx INTEGER NOT NULL) STRICT;
    CREATE TABLE active_memory_bucket_members (bucket_hash BLOB NOT NULL, logical_id TEXT NOT NULL, rev BLOB NOT NULL, PRIMARY KEY (bucket_hash, logical_id)) STRICT;
    CREATE TABLE ticket_set_roots (root_hash BLOB PRIMARY KEY, buckets BLOB NOT NULL) STRICT;
    CREATE TABLE ticket_buckets (bucket_hash BLOB PRIMARY KEY, bucket_idx INTEGER NOT NULL) STRICT;
    CREATE TABLE ticket_bucket_members (bucket_hash BLOB NOT NULL, logical_id TEXT NOT NULL, rev BLOB NOT NULL, PRIMARY KEY (bucket_hash, logical_id)) STRICT;
    CREATE TABLE edge_set_roots (root_hash BLOB PRIMARY KEY, buckets BLOB NOT NULL) STRICT;
    CREATE TABLE edge_buckets (bucket_hash BLOB PRIMARY KEY, bucket_idx INTEGER NOT NULL) STRICT;
    CREATE TABLE edge_bucket_members (bucket_hash BLOB NOT NULL, story TEXT NOT NULL, requires TEXT NOT NULL, PRIMARY KEY (bucket_hash, story, requires)) STRICT;
    CREATE TABLE blocked_stories (ticket_set BLOB NOT NULL, edge_set BLOB NOT NULL, story TEXT NOT NULL, PRIMARY KEY (ticket_set, edge_set, story)) STRICT;
    CREATE TABLE snapshots (hash BLOB PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, parent BLOB, restored_from BLOB, at INTEGER NOT NULL, actor TEXT NOT NULL, message TEXT NOT NULL, active_memory_set BLOB NOT NULL, archived_memory_set BLOB NOT NULL, ticket_set BLOB NOT NULL, edge_set BLOB NOT NULL, changes_digest BLOB NOT NULL) STRICT;
    CREATE TABLE lease_state (singleton INTEGER PRIMARY KEY, current_epoch INTEGER NOT NULL) STRICT;
    CREATE TABLE claim_heads (epoch INTEGER NOT NULL, story TEXT NOT NULL, claim_id INTEGER NOT NULL, run TEXT NOT NULL, turn TEXT NOT NULL, session TEXT NOT NULL, harness TEXT NOT NULL, model TEXT NOT NULL, worktree TEXT NOT NULL, lease_mode TEXT NOT NULL, last_heartbeat_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, beat_seq INTEGER NOT NULL, last_beat_model TEXT, PRIMARY KEY (epoch, story)) STRICT;
    CREATE TABLE handoffs (handoff_id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, snapshot BLOB NOT NULL, epoch INTEGER NOT NULL, story TEXT, branch TEXT, session TEXT, model TEXT, harness TEXT, token_count INTEGER, summary TEXT NOT NULL, completed_json TEXT NOT NULL, next_steps_json TEXT NOT NULL, touched_files_json TEXT NOT NULL, open_questions_json TEXT NOT NULL, verification TEXT, supersedes_id INTEGER, resolved_at INTEGER, request_id TEXT, request_digest BLOB) STRICT;
  `);

  const tBucket = hash32("tb0");
  const eBucket = hash32("eb0");
  const mBucket = hash32("mb0");
  const tRoot = hash32("tr");
  const eRoot = hash32("er");
  const mRoot = hash32("mr");
  const snapHash = hash32("snap1");

  db.query("INSERT INTO project VALUES (1, ?, ?, 536870912)").run("proj-uuid-1", nowSecs - 3600);
  db.query("INSERT INTO roots VALUES (?, ?, 'fs1', ?)").run(
    "wt-e7586f078ba33df8",
    "/mnt/Sabrent/homelab/secret-repo",
    nowSecs - 3600,
  );
  db.query("INSERT INTO roots VALUES (?, ?, 'fs2', ?)").run(
    "wt-9988776655443322",
    "/home/claud/.crew/private-work",
    nowSecs - 1800,
  );
  db.query("INSERT INTO lease_state VALUES (1, 3)").run();

  db.query("INSERT INTO ticket_set_roots VALUES (?, ?)").run(tRoot, makeBucketBlob(tBucket));
  db.query("INSERT INTO ticket_buckets VALUES (?, 0)").run(tBucket);
  db.query("INSERT INTO edge_set_roots VALUES (?, ?)").run(eRoot, makeBucketBlob(eBucket));
  db.query("INSERT INTO edge_buckets VALUES (?, 0)").run(eBucket);
  db.query("INSERT INTO active_memory_set_roots VALUES (?, ?)").run(mRoot, makeBucketBlob(mBucket));
  db.query("INSERT INTO active_memory_buckets VALUES (?, 0)").run(mBucket);

  const epicRev = hash32("epic-1");
  const s1Rev = hash32("s1");
  const s2Rev = hash32("s2");
  db.query(
    "INSERT INTO ticket_rev VALUES (?, 'E-FR', 'epic', NULL, 'Confidential Epic Name', NULL, NULL, NULL, NULL)",
  ).run(epicRev);
  db.query(
    "INSERT INTO ticket_rev VALUES (?, 'FR6', 'story', 'E-FR', 'Secret Story Title user@example.com', 3, 'claude', NULL, 'doing')",
  ).run(s1Rev);
  db.query(
    "INSERT INTO ticket_rev VALUES (?, 'FR9', 'story', 'E-FR', 'Inverted match', 2, NULL, NULL, 'todo')",
  ).run(s2Rev);
  db.query("INSERT INTO ticket_bucket_members VALUES (?, 'E-FR', ?)").run(tBucket, epicRev);
  db.query("INSERT INTO ticket_bucket_members VALUES (?, 'FR6', ?)").run(tBucket, s1Rev);
  db.query("INSERT INTO ticket_bucket_members VALUES (?, 'FR9', ?)").run(tBucket, s2Rev);
  db.query("INSERT INTO edge_bucket_members VALUES (?, 'FR9', 'FR6')").run(eBucket);
  db.query("INSERT INTO blocked_stories VALUES (?, ?, 'FR9')").run(tRoot, eRoot);

  db.query("INSERT INTO memory_text VALUES (1, ?, ?)").run(
    hash32("mem1"),
    "Never block UI thread; source at /mnt/Sabrent/homelab/secret-repo/lib.rs",
  );
  const memRev = hash32("mrev1");
  db.query(
    "INSERT INTO memory_rev VALUES (?, 'INV-UI', 'invariant', 1, 'FR6', 0, 1, ?, 'agent', 'verified', 'crates/ui/src/lib.rs', 'RenderLoop', NULL, '[]', '[]')",
  ).run(memRev, nowSecs - 60);
  db.query("INSERT INTO active_memory_bucket_members VALUES (?, 'INV-UI', ?)").run(mBucket, memRev);

  db.query("INSERT INTO snapshots VALUES (?, 7, NULL, NULL, ?, 'agent', ?, ?, ?, ?, ?, ?)").run(
    snapHash,
    nowSecs - 30,
    "Private commit message from /home/claud/repo",
    mRoot,
    mRoot,
    tRoot,
    eRoot,
    hash32("chg1"),
  );

  db.query(
    "INSERT INTO claim_heads VALUES (3, 'FR6', 1, 'run-42', 'turn-3', 'sess-1', 'claude', 'claude-opus-4-6', 'wt-9988776655443322', 'event', ?, ?, 4, 'claude-opus-4-6')",
  ).run(nowSecs - 10, nowSecs + 280);

  db.query(
    "INSERT INTO handoffs (created_at, snapshot, epoch, story, branch, harness, model, token_count, summary, completed_json, next_steps_json, touched_files_json, open_questions_json, verification) VALUES (?, ?, 3, 'FR6', 'feat/private', 'claude', 'claude-opus-4-6', 14200, 'Private checkpoint summary', '[\"Built matcher\"]', '[\"Finish walk\"]', '[\"/home/claud/secret.txt\"]', '[]', 'nextest green')",
  ).run(nowSecs - 15, snapHash);

  db.close();

  const cacheDb = new Database(join(wtDir, "cache.db"));
  cacheDb.exec(`
    PRAGMA user_version = 3;
    CREATE TABLE files (id INTEGER PRIMARY KEY);
    CREATE TABLE symbols (id INTEGER PRIMARY KEY);
    CREATE TABLE call_sites (id INTEGER PRIMARY KEY);
    INSERT INTO files VALUES (1), (2), (3);
    INSERT INTO symbols VALUES (1), (2), (3), (4), (5);
    INSERT INTO call_sites VALUES (1), (2);
  `);
  cacheDb.close();

  return { dataDir, distDir, dbPath };
}

describe("sanitize & heat decay", () => {
  it("strips local paths, emails, and tokens while preserving repo-relative paths", () => {
    expect(deriveProjectLabel(["/mnt/Sabrent/homelab/navo"], "abcdef12")).toBe("navo");
    expect(deriveWorktreeLabel("wt-e7586f078ba33df8", true)).toBe("main");
    expect(deriveWorktreeLabel("wt-e7586f078ba33df8", false)).toBe("wt-e7586f07");
    expect(sanitizeText("Read /mnt/Sabrent/homelab/navo/src/a.rs by user@example.com")).toBe(
      "Read [local-path] by [redacted-email]",
    );
    expect(sanitizeRepoPath("crates/navo-core/src/lib.rs")).toBe("crates/navo-core/src/lib.rs");
    expect(sanitizeRepoPath("/home/claud/private/notes.md")).toBe("notes.md");
  });

  it("matches Engram heat scores for pinned and decayed memories", () => {
    expect(computeHeat("invariant", true, 0, 999_999_999)).toBe(1000);
    expect(computeHeat("decision", false, 1_000_000, 1_000_000)).toBe(950);
    expect(computeHeat("finding", false, 0, 14 * 86_400)).toBe(400);
  });
});

describe("public aggregate overview reader and hardened HTTP server", () => {
  it("returns strictly safe aggregate telemetry with zero paths, emails, or private text", async () => {
    const nowSecs = 1_800_000_000;
    const { dataDir, distDir } = seedFixtureLedger(nowSecs);

    const overview = readPublicOverview(dataDir, nowSecs);
    expect(overview.totals.projects).toBe(1);
    expect(overview.totals.worktrees).toBe(2);
    expect(overview.totals.epics).toBe(1);
    expect(overview.totals.stories).toBe(2);
    expect(overview.totals.doing).toBe(1);
    expect(overview.totals.blocked).toBe(1);
    expect(overview.totals.activeClaims).toBe(1);
    expect(overview.totals.openHandoffs).toBe(1);
    expect(overview.totals.memories).toBe(1);
    expect(overview.totals.pinnedMemories).toBe(1);
    expect(overview.totals.indexedFiles).toBe(3);
    expect(overview.totals.indexedSymbols).toBe(5);
    expect(overview.totals.indexedCallSites).toBe(2);
    expect(overview.totals.cacheFormatVersion).toBe(3);
    expect(overview.latestEpoch).toBe(3);
    expect(overview.latestSnapshotSeq).toBe(7);
    expect(overview.latestSnapshotShort).toMatch(/^[a-f0-9]{8}$/);

    const serialized = JSON.stringify(overview);
    expect(serialized).not.toContain("/mnt/");
    expect(serialized).not.toContain("/home/");
    expect(serialized).not.toContain("user@example.com");
    expect(serialized).not.toContain("Confidential Epic");
    expect(serialized).not.toContain("Private commit");
    expect(serialized).not.toContain("secret-repo");

    const { server, shutdown } = createEngramServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      distDir,
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;

      const healthRes = await fetch(`${base}/api/health`);
      expect(healthRes.status).toBe(200);

      const overviewRes = await fetch(`${base}/api/overview`);
      expect(overviewRes.status).toBe(200);
      const body = (await overviewRes.json()) as OverviewPayload;
      expect(body.totals.indexedSymbols).toBe(5);
      expect(body.totals.stories).toBe(2);

      // Writes refused with 405
      const postRes = await fetch(`${base}/api/overview`, { method: "POST" });
      expect(postRes.status).toBe(405);

      // Private Mission Control API routes are retired from the public host
      const projectsRes = await fetch(`${base}/api/projects`);
      expect(projectsRes.status).toBe(404);
      const streamRes = await fetch(`${base}/api/stream`);
      expect(streamRes.status).toBe(404);

      // SPA routes (`/` and `/tickets`) both serve index.html cleanly
      const ticketsRes = await fetch(`${base}/tickets`);
      expect(ticketsRes.status).toBe(200);
    } finally {
      shutdown();
    }
  });

  it("handles an empty data directory gracefully with zero counts", () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), "engram-empty-"));
    tempDirs.push(emptyRoot);
    const overview = readPublicOverview(emptyRoot, 1_800_000_000);
    expect(overview.totals.projects).toBe(0);
    expect(overview.totals.indexedSymbols).toBe(0);
    expect(overview.latestSnapshotShort).toBeNull();
  });
});
