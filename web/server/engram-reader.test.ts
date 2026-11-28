/**
 * Integration and unit tests for the read-only Engram SQLite reader, sanitizer, and HTTP/SSE API.
 */

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOverview, readAllProjects } from "./engram-reader.ts";
import { createEngramServer } from "./index.ts";
import {
  computeHeat,
  deriveProjectLabel,
  deriveWorktreeLabel,
  sanitizeRepoPath,
  sanitizeText,
} from "./sanitize.ts";
import type { OverviewPayload, ProjectDetailPayload } from "./types.ts";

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
    CREATE TABLE activity_events (event_id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, at INTEGER NOT NULL, snapshot BLOB NOT NULL, story TEXT, epoch INTEGER NOT NULL, claim_id INTEGER, run TEXT, turn TEXT, session TEXT, harness TEXT, model TEXT, worktree TEXT, expires_at INTEGER, request_id TEXT, request_digest BLOB, last_heartbeat_at INTEGER, beat_count INTEGER) STRICT;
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
    "/mnt/Sabrent/homelab/navo",
    nowSecs - 3600,
  );
  db.query("INSERT INTO roots VALUES (?, ?, 'fs2', ?)").run(
    "wt-9988776655443322",
    "/home/claud/.crew/navo-work",
    nowSecs - 1800,
  );
  db.query("INSERT INTO lease_state VALUES (1, 2)").run();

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
    "INSERT INTO ticket_rev VALUES (?, 'E-FR', 'epic', NULL, 'Find Results', NULL, NULL, NULL, NULL)",
  ).run(epicRev);
  db.query(
    "INSERT INTO ticket_rev VALUES (?, 'FR6', 'story', 'E-FR', 'Wire name filter', 3, 'claude', NULL, 'doing')",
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
    "Never block UI thread; source at /mnt/Sabrent/homelab/navo/crates/navo-ui/lib.rs",
  );
  const memRev = hash32("mrev1");
  db.query(
    "INSERT INTO memory_rev VALUES (?, 'INV-UI', 'invariant', 1, 'FR6', 0, 1, ?, 'agent', 'verified', 'crates/navo-ui/src/lib.rs', 'RenderLoop', NULL, '[]', '[]')",
  ).run(memRev, nowSecs - 60);
  db.query("INSERT INTO active_memory_bucket_members VALUES (?, 'INV-UI', ?)").run(mBucket, memRev);

  db.query("INSERT INTO snapshots VALUES (?, 1, NULL, NULL, ?, 'agent', ?, ?, ?, ?, ?, ?)").run(
    snapHash,
    nowSecs - 30,
    "Seed fixture from /home/claud/repo",
    mRoot,
    mRoot,
    tRoot,
    eRoot,
    hash32("chg1"),
  );

  db.query(
    "INSERT INTO activity_events (kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, expires_at, beat_count) VALUES ('claimed', ?, ?, 'FR6', 2, 1, 'run-42', 'turn-3', 'sess-1', 'claude', 'claude-opus-4-6', 'wt-9988776655443322', ?, 4)",
  ).run(nowSecs - 20, snapHash, nowSecs + 280);

  db.query(
    "INSERT INTO claim_heads VALUES (2, 'FR6', 1, 'run-42', 'turn-3', 'sess-1', 'claude', 'claude-opus-4-6', 'wt-9988776655443322', 'event', ?, ?, 4, 'claude-opus-4-6')",
  ).run(nowSecs - 10, nowSecs + 280);

  db.query(
    "INSERT INTO handoffs (created_at, snapshot, epoch, story, branch, harness, model, token_count, summary, completed_json, next_steps_json, touched_files_json, open_questions_json, verification) VALUES (?, ?, 2, 'FR6', 'feat/fr6', 'claude', 'claude-opus-4-6', 14200, 'Clean checkpoint', '[\"Built matcher\"]', '[\"Finish walk\"]', '[\"crates/navo-fs/src/find/walk.rs\",\"/home/claud/secret.txt\"]', '[]', 'nextest green')",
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
    // After exactly 1 half-life (14 days = 20160 min) for finding (initial 800) => 400
    expect(computeHeat("finding", false, 0, 14 * 86_400)).toBe(400);
  });
});

describe("engram-reader and read-only HTTP/SSE server", () => {
  it("reads HEAD tickets, active claims, cache stats, and leaks zero raw host paths", async () => {
    const nowSecs = 1_800_000_000;
    const { dataDir, distDir, dbPath } = seedFixtureLedger(nowSecs);

    const projects = readAllProjects(dataDir, nowSecs);
    expect(projects.length).toBe(1);
    const navo = projects[0];
    expect(navo?.project.slug).toBe("navo");
    expect(navo?.project.counts.doing).toBe(1);
    expect(navo?.project.counts.blocked).toBe(1);
    expect(navo?.activeClaims.length).toBe(1);
    expect(navo?.activeClaims[0]?.worktree).toBe("wt-99887766");
    expect(navo?.project.cacheStats?.files).toBe(3);
    expect(navo?.project.cacheStats?.symbols).toBe(5);
    expect(navo?.handoffs[0]?.notes).toBeNull();

    const serialized = JSON.stringify(navo);
    expect(serialized).not.toContain("/mnt/Sabrent");
    expect(serialized).not.toContain("/home/claud");

    // Forward-compatibility test for Engram v1.2 (v3 schema) optional `handoffs.notes` column
    const v3Writer = new Database(dbPath);
    v3Writer.exec(`ALTER TABLE handoffs ADD COLUMN notes TEXT;`);
    v3Writer
      .query("UPDATE handoffs SET notes = ? WHERE handoff_id = 1")
      .run("Follow up with /home/claud/notes.md and admin@example.com");
    const afterV3 = readAllProjects(dataDir, nowSecs);
    expect(afterV3[0]?.handoffs[0]?.notes).toBe("Follow up with [local-path] and [redacted-email]");
    v3Writer.close();

    // Live WAL visibility test: write via separate writer connection without closing
    const writer = new Database(dbPath);
    writer.exec(`UPDATE claim_heads SET beat_seq = 9 WHERE story = 'FR6' AND epoch = 2;`);
    const afterWal = readAllProjects(dataDir, nowSecs);
    expect(afterWal[0]?.activeClaims[0]?.beatSeq).toBe(9);
    writer.close();

    // HTTP & SSE server verification
    const { server, shutdown } = createEngramServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      distDir,
      pollIntervalMs: 100,
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const overviewRes = await fetch(`${base}/api/overview`);
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as OverviewPayload;
      expect(overview.totals.projects).toBe(1);
      expect(overview.totals.indexedSymbols).toBe(5);

      const detailRes = await fetch(`${base}/api/projects/navo`);
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as ProjectDetailPayload;
      expect(detail.stories.length).toBe(2);

      const postRes = await fetch(`${base}/api/overview`, { method: "POST" });
      expect(postRes.status).toBe(405);

      const badSlug = await fetch(`${base}/api/projects/..%2Fetc`);
      expect(badSlug.status).toBe(400);

      // Verify initial SSE snapshot arrives cleanly
      const controller = new AbortController();
      const sseRes = await fetch(`${base}/api/stream?project=navo`, {
        signal: controller.signal,
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      const reader = sseRes.body?.getReader();
      expect(reader).toBeDefined();
      const chunk = await reader?.read();
      const text = new TextDecoder().decode(chunk?.value);
      expect(text).toContain("event: snapshot");
      controller.abort();
    } finally {
      shutdown();
    }

    const summary = buildOverview(projects, nowSecs);
    expect(summary.totals.stories).toBe(2);
  });
});
