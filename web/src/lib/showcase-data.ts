/**
 * Authoritative content definitions for Engram v1.2's 4-Act product showcase:
 * - Act II Evolution stages (`00`..`04`)
 * - Act III Interactive Engram Chambers (4 architectural interiors)
 * - Act IV `RequestV1` / stdio MCP (`2025-06-18`) wire samples
 */

import type { OverviewPayload } from "../../server/types.ts";
import { formatBytes, formatNumber } from "./format.ts";

export const COCKPIT_MISSION_CONTROL_URL = "https://cockpit.erzago.duckdns.org/#engram";
export const ROADMAPS_ENGRAM_URL = "https://roadmaps.erzago.duckdns.org/engram/";

export type EvolutionStageId = "no-memory" | "beads" | "v1-0" | "v1-1" | "v1-2";

export type EvolutionStage = {
  readonly index: number;
  readonly code: string;
  readonly id: EvolutionStageId;
  readonly shortLabel: string;
  readonly era: string;
  readonly badge?: string;
  readonly title: string;
  readonly subtitle: string;
  readonly summary: string;
  readonly geometryLabel: string;
  readonly metrics: readonly { readonly label: string; readonly value: string }[];
};

export const EVOLUTION_STAGES: readonly EvolutionStage[] = [
  {
    index: 0,
    code: "00",
    id: "no-memory",
    shortLabel: "No Memory",
    era: "Before Engram",
    title: "Manual Markdown Handoffs",
    subtitle: "Context lost at every 250k-token reset.",
    summary:
      "Agents wrote ephemeral prose handoffs that drifted within hours. Every fresh session paid thousands of tokens in blind ripgrep scans while parallel worktrees silently collided on overlapping edits.",
    geometryLabel: "Unanchored particle drift · broken references",
    metrics: [
      { label: "Continuity", value: "0% verified" },
      { label: "Reset penalty", value: "Every 250k tok" },
      { label: "Write safety", value: "Colliding edits" },
    ],
  },
  {
    index: 1,
    code: "01",
    id: "beads",
    shortLabel: "Beads",
    era: "External Graph",
    title: "External Issue Graph",
    subtitle: "Ordered tasks, blind to code and write leases.",
    summary:
      "Structured stories and prerequisite edges brought order to work queues. Yet task trackers stayed detached from verified source spans, exact token-budget packing, and epoch-fenced single-writer claims.",
    geometryLabel: "Loose floating DAG · detached context halo",
    metrics: [
      { label: "Work queue", value: "Story DAG" },
      { label: "Code spans", value: "Unverified" },
      { label: "Write fence", value: "Advisory only" },
    ],
  },
  {
    index: 2,
    code: "02",
    id: "v1-0",
    shortLabel: "v1.0",
    era: "Engram v1.0",
    title: "Merkle Ledger + L2 Recall + Fenced Leases",
    subtitle: "Cryptographic snapshots, verified spans, strict wire contract.",
    summary:
      "Authoritative SQLite ledger (`engram.db`) sealed memories, tickets, and DAG edges into 32-bucket SHA-256 Merkle roots with integer half-life heat decay, compiled-in tree-sitter + `gix` verified spans, epoch-fenced claims, and strict `RequestV1` CLI + stdio MCP (`2025-06-18`).",
    geometryLabel: "32-bucket SHA-256 Merkle lattice",
    metrics: [
      { label: "CAS lattice", value: "32 × SHA-256" },
      { label: "Wire contract", value: "MCP 2025-06-18" },
      { label: "Concurrency", value: "Epoch-fenced" },
    ],
  },
  {
    index: 3,
    code: "03",
    id: "v1-1",
    shortLabel: "v1.1",
    era: "Engram v1.1",
    title: "Fast gix Index & 250K Clean-Session Handoffs",
    subtitle: "85× faster warm indexing and structured 250k-token resets.",
    summary:
      "Direct `gix` index traversal with confined `O_NOFOLLOW` stat-skip cut 4,500-file indexing from 70.2 s → 6.45 s cold and 19.1 s → 0.22 s warm (85× faster). Normalized v3 `cache.db` shrank 193 → 53 MiB (3.6×), alongside `ticket.patch`, `--dry-run`, and structured clean-session handoffs.",
    geometryLabel: "High-velocity concentric gix sweep · v3 cache",
    metrics: [
      { label: "Cold index", value: "70.2 s → 6.45 s" },
      { label: "Warm index", value: "0.22 s (85×)" },
      { label: "v3 cache.db", value: "53 MiB (3.6×)" },
    ],
  },
  {
    index: 4,
    code: "04",
    id: "v1-2",
    shortLabel: "v1.2",
    era: "Engram v1.2",
    badge: "Now",
    title: "Rich Budgets & Multi-Story Boot",
    subtitle: "4,096-token default boot, 32k ceiling, Cockpit Mission Control.",
    summary:
      "Default boot lifted 499 → 4,096 tokens (up to 5 ready stories, pinned invariants, and 8 KiB handoff notes, 32,768-token ceiling, `--max-tokens` override for compact workers), backed by atomic `v2 → v3` ledger migration while live Mission Control graduated to Cockpit.",
    geometryLabel: "Radiant multi-orbital core · synced fleet",
    metrics: [
      { label: "Default boot", value: "499 → 4,096 tok" },
      { label: "Hard ceiling", value: "32,768 tok" },
      { label: "Handoff notes", value: "Up to 8 KiB" },
    ],
  },
];

export type ChamberId = "l1-ledger" | "l2-recall" | "fenced-leases" | "session-handoffs";

export type ChamberSpec = {
  readonly id: ChamberId;
  readonly code: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly tagline: string;
  readonly geometryHint: string;
  readonly invariants: readonly string[];
  readonly schema: string;
};

export const ENGRAM_CHAMBERS: readonly ChamberSpec[] = [
  {
    id: "l1-ledger",
    code: "CHAMBER 01",
    title: "L1 Content-Addressed Merkle Ledger",
    shortTitle: "Merkle Ledger",
    tagline: "Append-only SHA-256 snapshots where going back never erases history.",
    geometryHint: "4-ring snapshot strata · append-only rollback arc",
    invariants: [
      "Every commit links active memories, tickets, and edges under 32 × 32-byte SHA-256 bucket roots inside authoritative `engram.db`.",
      "Rollback appends a fresh snapshot `R` pointing back to an earlier state `A` — intermediate commits `B` and `C` remain readable forever.",
      "Deterministic 256-step integer half-life table produces bit-identical heat rankings across Linux, macOS, and Windows.",
    ],
    schema: `SNAPSHOT_HEAD (SHA-256, append-only)
 ├─ active_memory_set ─▶ 32×32B ─▶ memory_rev
 ├─ ticket_set        ─▶ 32×32B ─▶ epics/stories
 ├─ edge_set          ─▶ 32×32B ─▶ requires DAG
 └─ rollback          ─▶ appends R(from: A)`,
  },
  {
    id: "l2-recall",
    code: "CHAMBER 02",
    title: "L2 Verified Tree-Sitter Recall",
    shortTitle: "Verified Recall",
    tagline: "A line number only if the working file's bytes still match right now.",
    geometryHint: "Crystalline double helix · live gix blob check",
    invariants: [
      "Each Git worktree gets its own disposable v3 `cache.db` (53 MiB vs 193 MiB — 3.6× smaller) that can be deleted and rebuilt without touching `engram.db`.",
      "Direct `gix` tree traversal + confined `O_NOFOLLOW` stat-skip refreshes 4,500+ files in 0.22 s warm (85× faster).",
      "Before returning any symbol span, Engram hashes the live file blob; changed files answer `needsIndex` instead of lying with stale lines.",
    ],
    schema: `worktrees/<id>/cache.db (user_version = 3)
 ├─ files      ─▶ path_key, stat-skip, blob_id
 ├─ symbols    ─▶ Rust/TS/JS/Py/SQL tree-sitter
 ├─ call_sites ─▶ caller ─▶ callee spans
 └─ verify     ─▶ live == blob ? span : needsIndex`,
  },
  {
    id: "fenced-leases",
    code: "CHAMBER 03",
    title: "Epoch-Fenced Agent Leases",
    shortTitle: "Fenced Leases",
    tagline: "One story, one holder — a late release from a dead agent changes nothing.",
    geometryHint: "Core story node · single epoch-fenced orbital lease",
    invariants: [
      "Claims acquire a monotonically advancing `(epoch, claim_id)` fence token; concurrent claims fail closed with typed conflict errors.",
      "Timer (90 s) or event-hook (600 s) heartbeats extend `expires_at` and advance `beat_seq` without mutating snapshot history.",
      "Atomic `commit --release-claim` verifies the caller's fence before appending HEAD; a stalled agent returning late receives `lease_lost`.",
    ],
    schema: `claim_heads (PRIMARY KEY: epoch, story)
 ├─ fence     ─▶ (epoch, claim_id, run, session)
 ├─ heartbeat ─▶ beat_seq++, expires_at += ttl
 └─ stale     ─▶ fence < epoch ─▶ ERR lease_lost`,
  },
  {
    id: "session-handoffs",
    code: "CHAMBER 04",
    title: "250K Clean-Session Handoffs",
    shortTitle: "250K Handoffs",
    tagline: "Reset at 250k tokens without losing a single verified decision or file pointer.",
    geometryHint: "Concentric boot stream · 4,096-token thermal funnel",
    invariants: [
      "`engram handoff-save --notes` checkpoints summary, completed items, next steps, touched files, verification, and up to 8 KiB of rich notes tied to HEAD.",
      "`engram boot` packs pinned invariants, up to 5 ready stories, and `latestHandoff` inside 4,096 `cl100k_base` tokens by default (up to 32,768 ceiling).",
      "Compact worker lanes pass `--max-tokens 600` for lean packets; atomic `v2 → v3` ledger migrations upgrade seamlessly.",
    ],
    schema: `engram boot --story FR27 (4,096 / 32,768 cap)
 ├─ hot[]         ─▶ pins (1000) + warm decay
 ├─ ready[..5]    ─▶ unblocked frontier (P0..P3)
 └─ latestHandoff ─▶ summary + 8 KiB notes`,
  },
];

export type WireSampleId = "boot" | "boot-lean" | "ready" | "recall" | "handoff-save" | "index";

export type WireSample = {
  readonly id: WireSampleId;
  readonly label: string;
  readonly transport: string;
  readonly command: string;
  readonly note: string;
  readonly badges: readonly string[];
  readonly envelope: string;
};

/** Builds live-hydrated v1.2 CLI / stdio MCP wire samples using strictly safe aggregate metrics. */
export function buildWireSamples(overview: OverviewPayload | null): readonly WireSample[] {
  const t = overview?.totals;
  const headShort = overview?.latestSnapshotShort ?? "deb93e0d";
  const epoch = overview?.latestEpoch ?? 2;
  const ready = t?.ready ?? 52;
  const blocked = t?.blocked ?? 109;
  const files = t?.indexedFiles ?? 4533;
  const symbols = t?.indexedSymbols ?? 73303;
  const cacheSize = t && t.cacheBytes > 0 ? formatBytes(t.cacheBytes) : "53.3 MiB";
  const cacheVer = t && t.cacheFormatVersion > 0 ? t.cacheFormatVersion : 3;
  const pinnedCount = t && t.pinnedMemories > 0 ? t.pinnedMemories : 3;

  return [
    {
      id: "boot",
      label: "engram boot",
      transport: "CLI · MCP tools/call: engram_boot",
      command: "engram boot --story FR27",
      note: "Engram v1.2 default rich boot: 4,096 `cl100k_base` tokens (32,768 hard ceiling) delivering pinned invariants, up to 5 unblocked stories, and the latest clean-session handoff with up to 8 KiB notes.",
      badges: ["4,096 tok default", "32,768 ceiling", "Up to 5 ready stories"],
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "boot",
          data: {
            snapshot: headShort,
            epoch,
            pinnedCount,
            hot: [
              { id: "INV-01", kind: "invariant", heat: 1000, pinned: true },
              { id: "INV-02", kind: "invariant", heat: 1000, pinned: true },
              { id: "DEC-14", kind: "decision", heat: 928, pinned: false },
            ],
            ready: [
              { id: "FR27", priority: 3, status: "todo" },
              { id: "FR29", priority: 3, status: "todo" },
              { id: "FR31", priority: 2, status: "todo" },
              { id: "NV12", priority: 2, status: "todo" },
              { id: "NV15", priority: 1, status: "todo" },
            ],
            latestHandoff: {
              open: t?.openHandoffs ?? 1,
              snapshotDrifted: false,
              notesBytes: 1840,
            },
          },
          budget: {
            tokenizer: "cl100k_base",
            maxTokens: 4096,
            ceilingTokens: 32768,
            usedTokens: 1624,
            truncated: false,
          },
        },
        null,
        2,
      ),
    },
    {
      id: "boot-lean",
      label: "boot --max-tokens 600",
      transport: "CLI · Lean Worker Override",
      command: "engram boot --story FR27 --max-tokens 600",
      note: "Compact worker mode: override the default 4,096-token budget down to 600 tokens for subagents and fast narrow-scope lanes without sacrificing pinned invariants.",
      badges: ["600 tok override", "Pins protected", "Deterministic trim"],
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "boot",
          data: {
            snapshot: headShort,
            epoch,
            hot: [
              { id: "INV-01", kind: "invariant", heat: 1000, pinned: true },
              { id: "INV-02", kind: "invariant", heat: 1000, pinned: true },
            ],
            ready: [{ id: "FR27", priority: 3, status: "todo" }],
            latestHandoff: { summary: "Focused slice ready; gates green.", snapshotDrifted: false },
          },
          budget: {
            tokenizer: "cl100k_base",
            maxTokens: 600,
            usedTokens: 548,
            truncated: false,
          },
        },
        null,
        2,
      ),
    },
    {
      id: "ready",
      label: "engram ready",
      transport: "CLI · MCP tools/call: engram_ready",
      command: "engram ready --limit 5",
      note: `Returns the actionable DAG frontier from materialized closure (${formatNumber(ready)} unblocked, ${formatNumber(blocked)} waiting on prerequisites).`,
      badges: ["DAG frontier", "Cycle-free", "Priority DESC"],
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "ready",
          data: {
            snapshot: headShort,
            summary: { ready, blocked },
            items: [
              { id: "FR27", priority: 3, status: "todo" },
              { id: "FR29", priority: 3, status: "todo" },
              { id: "FR31", priority: 2, status: "todo" },
              { id: "NV12", priority: 2, status: "todo" },
              { id: "NV15", priority: 1, status: "todo" },
            ],
          },
        },
        null,
        2,
      ),
    },
    {
      id: "recall",
      label: "engram recall",
      transport: "CLI · MCP tools/call: engram_recall",
      command: 'engram recall --query "verify_blob" --path src/',
      note: `Verified L2 tree-sitter recall over ${formatNumber(files)} files & ${formatNumber(symbols)} symbols (${cacheSize} v${cacheVer} cache.db). Every line range is hash-verified against live disk bytes.`,
      badges: ["gix blob check", "0 stale spans", `v${cacheVer} cache.db`],
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "recall",
          data: {
            cacheFormatVersion: cacheVer,
            indexedFiles: files,
            indexedSymbols: symbols,
            verifiedAgainstLiveBlob: true,
            hits: [
              {
                path: "src/recall/verify.rs",
                symbol: "verify_blob",
                kind: "function",
                lines: [42, 68],
                blobPrefix: "9f3c8a12",
                fresh: true,
              },
            ],
          },
        },
        null,
        2,
      ),
    },
    {
      id: "handoff-save",
      label: "engram handoff-save",
      transport: "CLI · 250K Clean-Session Checkpoint",
      command:
        'engram handoff-save --story FR27 --notes "Verified v3 migration and gix stat-skip bounds."',
      note: "Persists a structured clean-session checkpoint with up to 8 KiB of rich markdown notes linked to Merkle HEAD so the next fresh session resumes seamlessly.",
      badges: ["Up to 8 KiB notes", "Drift-checked", "v3 ledger schema"],
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "handoff_save",
          data: {
            snapshot: headShort,
            epoch,
            story: "FR27",
            notesBytes: 54,
            maxNotesBytes: 8192,
            supersedesPrevious: true,
          },
        },
        null,
        2,
      ),
    },
    {
      id: "index",
      label: "engram index --all",
      transport: "CLI · Direct gix L2 Refresh",
      command: "engram index --all",
      note: "Direct `gix` index walk with confined `O_NOFOLLOW` stat-skip refreshes 4,500+ files in 0.22 s warm (6.45 s cold) into a normalized v3 `cache.db`.",
      badges: ["0.22 s warm (85×)", "O_NOFOLLOW safe", "Disposable cache"],
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "index",
          data: {
            mode: "warm",
            cacheFormatVersion: cacheVer,
            filesScanned: files,
            filesReparsed: 2,
            symbolsTotal: symbols,
            cacheBytes: t?.cacheBytes ?? 55_889_100,
            elapsedMs: 220,
          },
        },
        null,
        2,
      ),
    },
  ];
}
