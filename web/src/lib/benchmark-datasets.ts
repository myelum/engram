/**
 * Verified empirical monorepo datasets for Version Evolution, Merkle Scaling,
 * Live 14-Hour Production Velocity, and Field Telemetry (40-crate Rust monorepo,
 * 4,582 eligible source files, 196 Wave-1 tickets). Zero React/DOM imports.
 */

export type VersionDimensionId = "warm-index" | "cold-index" | "storage" | "context";

export type VersionBarItem = {
  readonly id: string;
  readonly stage: string;
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly deltaBadge: string;
  readonly detail: string;
  readonly tone: "baseline" | "mid" | "v11" | "leader";
};

export type VersionDimension = {
  readonly id: VersionDimensionId;
  readonly label: string;
  readonly unit: string;
  readonly scale: "linear" | "log";
  readonly headline: string;
  readonly caption: string;
  readonly items: readonly VersionBarItem[];
};

export type MerkleScalePoint = {
  readonly snapshots: number;
  readonly bootP50Ms: number;
  readonly bootP95Ms: number;
  readonly checkMs: number | null;
  readonly note: string;
};

export type VelocityPoint = {
  readonly time: string;
  readonly hours: number;
  readonly seq: number;
  readonly done: number;
  readonly delta: number;
  readonly callout: string | null;
  readonly note: string;
};

export type TelemetryMetric = {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly accent?: boolean;
};

export const VERSION_DIMENSIONS: readonly VersionDimension[] = [
  {
    id: "warm-index",
    label: "Warm Index",
    unit: "s",
    scale: "log",
    headline: "85× faster warm L2 refresh via direct gix blob hashing",
    caption: "Measured warm `engram index --all` across 4,582 eligible Rust workspace files.",
    items: [
      {
        id: "warm-v10",
        stage: "v1.0",
        label: "Engram v1.0 (subprocess git + v1 cache)",
        value: 19.1,
        formattedValue: "19.1 s",
        deltaBadge: "baseline",
        detail: "Full warm re-walk before direct gix & mtime fast path",
        tone: "baseline",
      },
      {
        id: "warm-v11",
        stage: "v1.1",
        label: "Engram v1.1 (direct gix + v3 cache)",
        value: 0.22,
        formattedValue: "0.22 s",
        deltaBadge: "−98.8% · 85×",
        detail: "Sub-quarter-second incremental verification",
        tone: "v11",
      },
      {
        id: "warm-v12",
        stage: "v1.2",
        label: "Engram v1.2 Live (4,582 files)",
        value: 0.27,
        formattedValue: "0.27 s",
        deltaBadge: "−98.6% · 71×",
        detail: "Sustained live workspace refresh with 74,393 symbols",
        tone: "leader",
      },
    ],
  },
  {
    id: "cold-index",
    label: "Cold Index",
    unit: "s",
    scale: "linear",
    headline: "10.9× faster cold full-repo parse from scratch",
    caption: "Clean cold `engram index --all` parsing 4,582 source files into tree-sitter symbols.",
    items: [
      {
        id: "cold-v10",
        stage: "v1.0",
        label: "Engram v1.0 Cold Index",
        value: 70.2,
        formattedValue: "70.2 s",
        deltaBadge: "baseline",
        detail: "Initial cold ingestion on 40-crate monorepo",
        tone: "baseline",
      },
      {
        id: "cold-v11",
        stage: "v1.1",
        label: "Engram v1.1 Cold Index (direct gix)",
        value: 6.45,
        formattedValue: "6.45 s",
        deltaBadge: "−90.8% · 10.9×",
        detail: "Zero git subprocess fan-out; streaming tree-sitter pass",
        tone: "v11",
      },
      {
        id: "cold-v12",
        stage: "v1.2",
        label: "Engram v1.2 Cold Index (4,582 files)",
        value: 6.45,
        formattedValue: "6.45 s",
        deltaBadge: "−90.8% · 10.9×",
        detail: "Held flat at 6.45 s with 317,291 call sites indexed",
        tone: "leader",
      },
    ],
  },
  {
    id: "storage",
    label: "Storage Density",
    unit: "KiB / MiB",
    scale: "log",
    headline: "48.8× denser per ticket than Beads + 71% smaller L2 cache",
    caption: "Ledger footprint per tracked ticket and disposable worktree L2 cache size.",
    items: [
      {
        id: "store-beads",
        stage: "Beads",
        label: "Beads (.beads Dolt · 54 issues · 26.0 MiB)",
        value: 493,
        formattedValue: "493 KiB/ticket",
        deltaBadge: "48.8× heavier",
        detail: "26.0 MiB external Dolt database for 54 issues",
        tone: "baseline",
      },
      {
        id: "store-v10-cache",
        stage: "v1.0",
        label: "Engram v1.0 L2 Cache (pre-v3)",
        value: 193.1,
        formattedValue: "193.1 MiB cache",
        deltaBadge: "baseline cache",
        detail: "Uncompressed v1 worktree cache before v3 schema",
        tone: "mid",
      },
      {
        id: "store-v12-cache",
        stage: "v1.1–v1.2",
        label: "Engram v1.1/v1.2 v3 Worktree Cache",
        value: 54.3,
        formattedValue: "53.3–55.3 MiB",
        deltaBadge: "−71% · 3.6×",
        detail: "Disposable per-worktree L2 index (4,582 files)",
        tone: "v11",
      },
      {
        id: "store-v12-ledger",
        stage: "v1.2",
        label: "Engram v1.2 Authoritative Ledger (196 tickets)",
        value: 10.1,
        formattedValue: "10.1 KiB/ticket",
        deltaBadge: "−98.0% · 48.8×",
        detail: "1.93 MiB total SQLite ledger across 196 Wave-1 tickets",
        tone: "leader",
      },
    ],
  },
  {
    id: "context",
    label: "Context Compression",
    unit: "tokens",
    scale: "log",
    headline: "−99.7% context footprint vs raw plans (351× smaller boot)",
    caption: "Measured cl100k_base token budget loaded to resume work on the 40-crate monorepo.",
    items: [
      {
        id: "ctx-nomem",
        stage: "No Memory",
        label: "No-Memory Cold Rediscover (Arm B)",
        value: 230617,
        formattedValue: "230,617 tok",
        deltaBadge: "1.28× plans",
        detail: "30 tool calls to rebuild working state from scratch",
        tone: "baseline",
      },
      {
        id: "ctx-plans",
        stage: "Raw Plans",
        label: "20 Active Markdown Plans (722 KB)",
        value: 180432,
        formattedValue: "180,432 tok",
        deltaBadge: "100% baseline",
        detail: "Raw prose plans before budget packing",
        tone: "baseline",
      },
      {
        id: "ctx-prose",
        stage: "Prose",
        label: "Manual Prose Handoff Session (Arm A)",
        value: 14812,
        formattedValue: "14,812 tok",
        deltaBadge: "−91.8%",
        detail: "Prompt total with ~320-token manual summary",
        tone: "mid",
      },
      {
        id: "ctx-beads",
        stage: "Beads",
        label: "Beads `bd ready --json` (54 issues)",
        value: 2002,
        formattedValue: "2,002 tok",
        deltaBadge: "−98.9%",
        detail: "8.0 KB JSON queue dump, zero code/lease context",
        tone: "mid",
      },
      {
        id: "ctx-v12-rich",
        stage: "v1.2 Rich",
        label: "Engram v1.2 Live Boot (196 tickets · 5 ready)",
        value: 513,
        formattedValue: "513 tok",
        deltaBadge: "−99.7% · 351×",
        detail: "2.0 KB deterministic packet (4,096 tok cap)",
        tone: "leader",
      },
      {
        id: "ctx-v12-lean",
        stage: "v1.2 Lean",
        label: "Engram v1.2 Lean Worker (`--max-tokens 600`)",
        value: 414,
        formattedValue: "414 tok",
        deltaBadge: "−99.8% · 436×",
        detail: "Tight worker packet with invariants + active handoff",
        tone: "leader",
      },
    ],
  },
];

export const MERKLE_SCALING_POINTS: readonly MerkleScalePoint[] = [
  {
    snapshots: 10,
    bootP50Ms: 26.9,
    bootP95Ms: 34.8,
    checkMs: null,
    note: "Early ledger: 26.9 ms cold boot p50 / 34.8 ms p95.",
  },
  {
    snapshots: 100,
    bootP50Ms: 34.7,
    bootP95Ms: 41.1,
    checkMs: null,
    note: "10× history depth adds only +7.8 ms to cold boot p50.",
  },
  {
    snapshots: 500,
    bootP50Ms: 63.5,
    bootP95Ms: 66.7,
    checkMs: 109.8,
    note: "50× history depth stays sublinear (63.5 ms boot p50; 109.8 ms full `engram check`).",
  },
];

export const WARM_MCP_GATE_MS = 50;
export const WARM_MCP_SINGLE_P95_MS = 5.36;
export const WARM_MCP_CONCURRENT_P95_MS = 5.5;

export const PRODUCTION_VELOCITY_POINTS: readonly VelocityPoint[] = [
  {
    time: "06:38",
    hours: 0,
    seq: 9,
    done: 0,
    delta: 0,
    callout: "Seeded (179)",
    note: "Wave 1 ledger seeded with 179 remaining stories on the 40-crate monorepo.",
  },
  {
    time: "07:05",
    hours: 0.45,
    seq: 19,
    done: 5,
    delta: 5,
    callout: null,
    note: "First 5 reviewed stories closed before the v1.2 upgrade window.",
  },
  {
    time: "09:29",
    hours: 2.85,
    seq: 25,
    done: 12,
    delta: 7,
    callout: "v1.2 live",
    note: "Engram v1.2 cutover (07:10–09:20) completed cleanly; 12 cumulative stories closed.",
  },
  {
    time: "10:31",
    hours: 3.88,
    seq: 37,
    done: 22,
    delta: 10,
    callout: "Peak +10/hr",
    note: "Peak sprint burst: +10 reviewed stories closed in 62 minutes across parallel workers.",
  },
  {
    time: "11:36",
    hours: 4.97,
    seq: 45,
    done: 26,
    delta: 4,
    callout: null,
    note: "Parallel Windows VM verification passes running alongside main-thread stories.",
  },
  {
    time: "12:59",
    hours: 6.35,
    seq: 57,
    done: 32,
    delta: 6,
    callout: null,
    note: "Mid-day clean-session resets resumed via `handoff-save` with zero context loss.",
  },
  {
    time: "13:57",
    hours: 7.32,
    seq: 71,
    done: 39,
    delta: 7,
    callout: "+7 in 58m",
    note: "Afternoon acceleration: +7 stories closed in 58 minutes across fresh 250k-token sessions.",
  },
  {
    time: "15:42",
    hours: 9.07,
    seq: 79,
    done: 43,
    delta: 4,
    callout: "43/179 · 24.0%",
    note: "End of active Wave 1 sprint: 43 of 179 closed (24.0%); overall Wave 1 moved 62% → 71.5% (331/463).",
  },
];

export const FIELD_TELEMETRY_METRICS: readonly TelemetryMetric[] = [
  {
    id: "delivery",
    label: "Sprint Delivery",
    value: "43 / 179",
    detail: "24.0% backlog closed in 1 day · 60 commits · Wave 1 62% → 71.5%",
    accent: true,
  },
  {
    id: "compression",
    label: "Context Compression",
    value: "−99.7%",
    detail: "513 vs 180,432 raw plan tokens · 0.06 s cold symbol recall",
    accent: true,
  },
  {
    id: "coverage",
    label: "L2 Code Coverage",
    value: "94.5%",
    detail: "4,582 / 4,848 files · 74,393 symbols · 317,291 call sites",
  },
  {
    id: "leases",
    label: "Lease Discipline (50 claims)",
    value: "74% / 26%",
    detail: "37 clean releases · 13 TTL auto-recoveries · 0 write collisions",
  },
];

export const CANDID_TAKEAWAY =
  "Not magic exponential velocity — sustained linear throughput (~4.8 reviewed stories/hr) that refuses to decay across 250k-token session resets. The order-of-magnitude gains (9×–85×) live in context compression, warm gix indexing, and per-ticket storage density.";
