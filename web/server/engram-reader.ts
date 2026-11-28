/**
 * Domain assembly for sanitized Engram project payloads and cross-project overview metrics.
 * Delegates SQLite queries to `ledger-queries.ts` and privacy scrubbing to `sanitize.ts`.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type DiscoveredProject,
  discoverProjectDirs,
  queryLedgerBundle,
  readWorktreeCacheStats,
  safeFileSize,
} from "./ledger-queries.ts";
import {
  bytesToHex,
  computeHeat,
  deriveProjectLabel,
  deriveWorktreeLabel,
  normalizePriority,
  priorityToLabel,
  sanitizeMeta,
  sanitizeRepoPath,
  sanitizeText,
  toProjectSlug,
} from "./sanitize.ts";
import type {
  ActiveClaimItem,
  ActivityEventItem,
  EdgeItem,
  EpicItem,
  HandoffItem,
  MemoryItem,
  MemoryKind,
  OverviewPayload,
  ProjectDetailPayload,
  ProjectSummary,
  SnapshotItem,
  StoryItem,
  TicketStage,
  TicketStatus,
} from "./types.ts";

const VALID_MEMORY_KINDS = new Set<MemoryKind>([
  "invariant",
  "decision",
  "blocker",
  "finding",
  "file",
]);

function parseJsonStringList(raw: string, isPaths: boolean): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed.slice(0, 32)) {
      if (typeof item !== "string") continue;
      const clean = isPaths ? sanitizeRepoPath(item) : sanitizeText(item.trim());
      if (clean) out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeTicketStatus(raw: string | null): TicketStatus {
  return raw === "doing" || raw === "done" ? raw : "todo";
}

function normalizeMemoryKind(raw: string): MemoryKind {
  return VALID_MEMORY_KINDS.has(raw as MemoryKind) ? (raw as MemoryKind) : "finding";
}

function assembleProjectDetail(
  discovered: DiscoveredProject,
  nowSecs: number,
): ProjectDetailPayload | null {
  try {
    const raw = queryLedgerBundle(discovered.dbPath, nowSecs);
    if (!raw) return null;

    const primaryRootId = raw.rootRows[0]?.root_id ?? null;
    const label = deriveProjectLabel(
      raw.rootRows.map((r) => r.root_path),
      discovered.dirHash,
    );
    const slug = toProjectSlug(label, discovered.dirHash);
    const worktreeLabelMap = new Map<string, string>();
    const worktrees: string[] = [];
    for (const root of raw.rootRows) {
      const wtLabel = deriveWorktreeLabel(root.root_id, root.root_id === primaryRootId);
      worktreeLabelMap.set(root.root_id, wtLabel);
      worktrees.push(wtLabel);
    }

    const headHash = bytesToHex(raw.headRow.hash);
    const headShort = headHash.slice(0, 8);
    const snapshots: SnapshotItem[] = raw.snapRows.map((s) => {
      const h = bytesToHex(s.hash);
      return {
        seq: s.seq,
        hash: h,
        shortHash: h.slice(0, 8),
        at: s.at,
        actor: sanitizeMeta(s.actor, 48) ?? "agent",
        message: sanitizeText(s.message),
      };
    });

    const requiresMap = new Map<string, string[]>();
    const blocksMap = new Map<string, string[]>();
    const edges: EdgeItem[] = raw.edgeRows.map((e) => {
      const reqList = requiresMap.get(e.story) ?? [];
      reqList.push(e.requires);
      requiresMap.set(e.story, reqList);
      const blkList = blocksMap.get(e.requires) ?? [];
      blkList.push(e.story);
      blocksMap.set(e.requires, blkList);
      return { story: e.story, requires: e.requires };
    });

    const storyTitles = new Map<string, string>();
    for (const t of raw.ticketRows) {
      storyTitles.set(t.logical_id, sanitizeText(t.title));
    }

    const activeClaimByStory = new Map<string, ActiveClaimItem>();
    const activeClaims: ActiveClaimItem[] = raw.claimRows.map((c) => {
      const ttlRemainingSec = Math.max(0, c.expires_at - nowSecs);
      const ttlTotalSec = Math.max(ttlRemainingSec, c.expires_at - c.last_heartbeat_at, 60);
      const wtLabel =
        worktreeLabelMap.get(c.worktree) ??
        deriveWorktreeLabel(c.worktree, c.worktree === primaryRootId);
      const item: ActiveClaimItem = {
        claimId: c.claim_id,
        epoch: c.epoch,
        story: c.story,
        storyTitle: storyTitles.get(c.story) ?? null,
        run: sanitizeMeta(c.run, 48) ?? "run",
        turn: sanitizeMeta(c.turn, 48) ?? "turn",
        session: sanitizeMeta(c.session, 48) ?? "session",
        harness: sanitizeMeta(c.harness, 32) ?? "agent",
        model: sanitizeMeta(c.last_beat_model ?? c.model, 64) ?? "unknown",
        worktree: wtLabel,
        leaseMode: sanitizeMeta(c.lease_mode, 24) ?? "timer",
        lastHeartbeatAt: c.last_heartbeat_at,
        expiresAt: c.expires_at,
        beatSeq: c.beat_seq,
        lastBeatModel: sanitizeMeta(c.last_beat_model, 64),
        ttlRemainingSec,
        ttlTotalSec,
      };
      activeClaimByStory.set(c.story, item);
      return item;
    });

    const stories: StoryItem[] = [];
    const epicAccumulator = new Map<
      string,
      {
        title: string;
        storyCount: number;
        ready: number;
        doing: number;
        blocked: number;
        done: number;
      }
    >();

    for (const row of raw.ticketRows) {
      if (row.kind === "epic") {
        epicAccumulator.set(row.logical_id, {
          title: sanitizeText(row.title),
          storyCount: 0,
          ready: 0,
          doing: 0,
          blocked: 0,
          done: 0,
        });
      }
    }

    let readyCount = 0;
    let doingCount = 0;
    let blockedCount = 0;
    let doneCount = 0;

    for (const row of raw.ticketRows) {
      if (row.kind !== "story") continue;
      const status = normalizeTicketStatus(row.status);
      const isBlocked = status === "todo" && raw.blockedStories.has(row.logical_id);
      let stage: TicketStage;
      if (status === "done") {
        stage = "done";
        doneCount += 1;
      } else if (status === "doing") {
        stage = "doing";
        doingCount += 1;
      } else if (isBlocked) {
        stage = "blocked";
        blockedCount += 1;
      } else {
        stage = "ready";
        readyCount += 1;
      }

      const priority = normalizePriority(row.priority);
      const epicId = row.epic ?? "UNASSIGNED";
      const acc = epicAccumulator.get(epicId);
      if (acc) {
        acc.storyCount += 1;
        if (stage === "ready") acc.ready += 1;
        else if (stage === "doing") acc.doing += 1;
        else if (stage === "blocked") acc.blocked += 1;
        else acc.done += 1;
      }

      stories.push({
        id: row.logical_id,
        epic: epicId,
        title: sanitizeText(row.title),
        priority,
        priorityLabel: priorityToLabel(priority),
        status,
        stage,
        isBlocked,
        owner: sanitizeMeta(row.owner, 64),
        acceptance: row.acceptance ? sanitizeText(row.acceptance) : null,
        requires: requiresMap.get(row.logical_id) ?? [],
        blocks: blocksMap.get(row.logical_id) ?? [],
        activeClaim: activeClaimByStory.get(row.logical_id) ?? null,
      });
    }

    stories.sort((a, b) =>
      b.priority !== a.priority ? b.priority - a.priority : a.id.localeCompare(b.id),
    );

    const epics: EpicItem[] = Array.from(epicAccumulator.entries())
      .map(([id, acc]) => ({
        id,
        title: acc.title,
        storyCount: acc.storyCount,
        readyCount: acc.ready,
        doingCount: acc.doing,
        blockedCount: acc.blocked,
        doneCount: acc.done,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

    const memories: MemoryItem[] = raw.memoryRows
      .map((m) => {
        const kind = normalizeMemoryKind(m.kind);
        const pinned = m.pinned === 1;
        return {
          id: m.logical_id,
          kind,
          text: sanitizeText(m.text),
          story: m.story,
          pinned,
          lastTouch: m.last_touch,
          origin: sanitizeMeta(m.origin, 32) ?? "agent",
          verificationStatus: sanitizeMeta(m.verification_status, 32) ?? "unverified",
          evidencePath: sanitizeRepoPath(m.evidence_path),
          evidenceSymbol: sanitizeMeta(m.evidence_symbol, 96),
          heat: computeHeat(kind, pinned, m.last_touch, nowSecs),
        };
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (b.heat !== a.heat) return b.heat - a.heat;
        return a.id.localeCompare(b.id);
      });

    const recentActivity: ActivityEventItem[] = raw.activityRows.map((ev) => ({
      eventId: ev.event_id,
      kind: sanitizeMeta(ev.kind, 32) ?? "event",
      at: ev.at,
      snapshotShort: bytesToHex(ev.snapshot).slice(0, 8),
      story: ev.story,
      storyTitle: ev.story ? (storyTitles.get(ev.story) ?? null) : null,
      epoch: ev.epoch,
      claimId: ev.claim_id,
      run: sanitizeMeta(ev.run, 48),
      turn: sanitizeMeta(ev.turn, 48),
      harness: sanitizeMeta(ev.harness, 32),
      model: sanitizeMeta(ev.model, 64),
      worktree: ev.worktree
        ? (worktreeLabelMap.get(ev.worktree) ??
          deriveWorktreeLabel(ev.worktree, ev.worktree === primaryRootId))
        : null,
      expiresAt: ev.expires_at,
      beatCount: ev.beat_count,
    }));

    const handoffs: HandoffItem[] = raw.handoffRows.map((h) => {
      const snapHex = bytesToHex(h.snapshot);
      return {
        handoffId: h.handoff_id,
        createdAt: h.created_at,
        snapshotShort: snapHex.slice(0, 8),
        snapshotDrifted: snapHex !== headHash,
        epoch: h.epoch,
        story: h.story,
        branch: sanitizeMeta(h.branch, 64),
        harness: sanitizeMeta(h.harness, 32),
        model: sanitizeMeta(h.model, 64),
        tokenCount: h.token_count,
        summary: sanitizeText(h.summary),
        completed: parseJsonStringList(h.completed_json, false),
        nextSteps: parseJsonStringList(h.next_steps_json, false),
        touchedFiles: parseJsonStringList(h.touched_files_json, true),
        openQuestions: parseJsonStringList(h.open_questions_json, false),
        verification: h.verification ? sanitizeText(h.verification) : null,
        notes: h.notes ? sanitizeText(h.notes) : null,
        supersedesId: h.supersedes_id,
        resolvedAt: h.resolved_at,
        isOpen: h.resolved_at === null,
      };
    });

    const openHandoffs = handoffs.filter((h) => h.isOpen).length;
    const pinnedMemories = memories.filter((m) => m.pinned).length;
    const ledgerBytes = safeFileSize(discovered.dbPath) + safeFileSize(`${discovered.dbPath}-wal`);
    const cacheStats = readWorktreeCacheStats(discovered.dirPath);

    const fingerprintInput = JSON.stringify({
      headHash,
      headSeq: raw.headRow.seq,
      epoch: raw.epoch,
      lastEvent: recentActivity[0]?.eventId ?? 0,
      lastHandoff: handoffs[0]?.handoffId ?? 0,
      openHandoffs,
      claims: activeClaims.map((c) => [c.claimId, c.story, c.beatSeq, c.expiresAt]),
      cache: cacheStats ? [cacheStats.files, cacheStats.symbols, cacheStats.bytes] : null,
    });
    const versionHash = createHash("sha256").update(fingerprintInput).digest("hex").slice(0, 16);

    const summary: ProjectSummary = {
      slug,
      label,
      projectId: raw.projectRow.project_id,
      createdAt: raw.projectRow.created_at,
      headSeq: raw.headRow.seq,
      headHash,
      headShort,
      headAt: raw.headRow.at,
      headActor: sanitizeMeta(raw.headRow.actor, 48) ?? "agent",
      headMessage: sanitizeText(raw.headRow.message),
      epoch: raw.epoch,
      worktreeCount: Math.max(1, worktrees.length),
      openHandoffs,
      ledgerBytes,
      storageCapBytes: raw.projectRow.storage_cap_bytes,
      cacheStats,
      counts: {
        epics: epics.length,
        stories: stories.length,
        ready: readyCount,
        doing: doingCount,
        blocked: blockedCount,
        done: doneCount,
        activeClaims: activeClaims.length,
        memories: memories.length,
        pinnedMemories,
      },
      versionHash,
    };

    return {
      serverTime: nowSecs,
      project: summary,
      worktrees: worktrees.length > 0 ? worktrees : ["main"],
      snapshots,
      epics,
      stories,
      edges,
      activeClaims,
      recentActivity,
      handoffs,
      memories,
      versionHash,
    };
  } catch (err) {
    console.error(`engram-reader failed project=${discovered.dirHash.slice(0, 8)}`, err);
    return null;
  }
}

/** Reads every discovered Engram project and disambiguates duplicate slugs deterministically. */
export function readAllProjects(
  dataDir: string,
  nowSecs = Math.floor(Date.now() / 1000),
): ProjectDetailPayload[] {
  const dirs = discoverProjectDirs(dataDir);
  const raw: { dirHash: string; detail: ProjectDetailPayload }[] = [];
  for (const d of dirs) {
    const detail = assembleProjectDetail(d, nowSecs);
    if (detail) raw.push({ dirHash: d.dirHash, detail });
  }

  const slugCounts = new Map<string, number>();
  for (const item of raw) {
    slugCounts.set(item.detail.project.slug, (slugCounts.get(item.detail.project.slug) ?? 0) + 1);
  }

  return raw
    .map(({ dirHash, detail }) => {
      if ((slugCounts.get(detail.project.slug) ?? 0) <= 1) return detail;
      const disambiguatedSlug = `${detail.project.slug}-${dirHash.slice(0, 6)}`;
      return {
        ...detail,
        project: {
          ...detail.project,
          slug: disambiguatedSlug,
          label: `${detail.project.label} (${dirHash.slice(0, 6)})`,
        },
      };
    })
    .sort((a, b) => b.project.headAt - a.project.headAt);
}

/** Aggregates cross-project live telemetry for the landing page and overview API. */
export function buildOverview(
  details: readonly ProjectDetailPayload[],
  nowSecs = Math.floor(Date.now() / 1000),
): OverviewPayload {
  const projects = details.map((d) => d.project);
  let epics = 0;
  let stories = 0;
  let ready = 0;
  let doing = 0;
  let blocked = 0;
  let done = 0;
  let activeClaims = 0;
  let openHandoffs = 0;
  let indexedFiles = 0;
  let indexedSymbols = 0;
  let cacheBytes = 0;
  let ledgerBytes = 0;

  for (const p of projects) {
    epics += p.counts.epics;
    stories += p.counts.stories;
    ready += p.counts.ready;
    doing += p.counts.doing;
    blocked += p.counts.blocked;
    done += p.counts.done;
    activeClaims += p.counts.activeClaims;
    openHandoffs += p.openHandoffs;
    ledgerBytes += p.ledgerBytes;
    if (p.cacheStats) {
      indexedFiles += p.cacheStats.files;
      indexedSymbols += p.cacheStats.symbols;
      cacheBytes += p.cacheStats.bytes;
    }
  }

  return {
    serverTime: nowSecs,
    projects,
    totals: {
      projects: projects.length,
      epics,
      stories,
      ready,
      doing,
      blocked,
      done,
      activeClaims,
      openHandoffs,
      indexedFiles,
      indexedSymbols,
      cacheBytes,
      ledgerBytes,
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
