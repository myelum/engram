/**
 * Engram's exact deterministic 256-step integer half-life cooling model (`src/core/heat.rs`),
 * live `cl100k_base` 4,096-token boot packet ranker, and thermal color/typography curves.
 */

import type { MemoryKind } from "../../server/types.ts";

export type KindSpec = {
  readonly label: string;
  readonly halfLifeDays: number;
  readonly startHeat: number;
};

export const MEMORY_KINDS: Readonly<Record<MemoryKind, KindSpec>> = {
  invariant: { label: "Invariant", halfLifeDays: 90, startHeat: 1000 },
  decision: { label: "Decision", halfLifeDays: 30, startHeat: 950 },
  blocker: { label: "Open blocker", halfLifeDays: 7, startHeat: 1000 },
  finding: { label: "Finding", halfLifeDays: 14, startHeat: 800 },
  file: { label: "File pointer", halfLifeDays: 2, startHeat: 750 },
};

/** Unpinned memories cooling below 32 drop out of `engram boot` (still found by `memory-search`). */
export const HEAT_FLOOR = 32;

/** Maximum simulated cooling horizon in days. */
export const MAX_SIM_DAY = 60;

/** Engram v1.2 default `engram boot` token budget (`cl100k_base`). */
export const BOOT_BUDGET_TOKENS = 4096;

/** Fixed overhead for envelope, ready stories (up to 5), and latest handoff summary. */
export const BOOT_BASE_TOKENS = 1180;

export type SampleMemory = {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly initialAgeDays: number;
  readonly pinned: boolean;
  readonly tokens: number;
  readonly text: string;
  readonly evidence: string;
};

export type RankedMemory = SampleMemory & {
  readonly heat: number;
};

export type BootPacketState = {
  readonly sent: readonly RankedMemory[];
  readonly cooled: readonly RankedMemory[];
  readonly usedTokens: number;
  readonly budgetTokens: number;
  readonly averageHeat: number;
};

/** Curated Engram engineering memories illustrating real half-life tiers & pin immunity. */
export const SAMPLE_MEMORIES: readonly SampleMemory[] = [
  {
    id: "INV-01",
    kind: "invariant",
    initialAgeDays: 42,
    pinned: true,
    tokens: 94,
    text: "Never return a stale line range — hash the live file blob first.",
    evidence: "src/recall/verify.rs",
  },
  {
    id: "INV-02",
    kind: "invariant",
    initialAgeDays: 36,
    pinned: true,
    tokens: 88,
    text: "Single writer per SQLite database; fence every lease with epoch.",
    evidence: "src/ledger/leases.rs",
  },
  {
    id: "BLK-09",
    kind: "blocker",
    initialAgeDays: 0,
    pinned: false,
    tokens: 112,
    text: "Two-writer race fixture needed before enabling batch compaction.",
    evidence: "tests/leases_fence.rs",
  },
  {
    id: "DEC-14",
    kind: "decision",
    initialAgeDays: 1,
    pinned: false,
    tokens: 126,
    text: "Lift default boot packet to 4,096 tokens with 32,768 hard ceiling.",
    evidence: "src/core/budget.rs",
  },
  {
    id: "FND-22",
    kind: "finding",
    initialAgeDays: 2,
    pinned: false,
    tokens: 108,
    text: "Direct gix tree traversal cuts warm 4,500-file refresh to 0.22 s.",
    evidence: "src/index/gix_walk.rs",
  },
  {
    id: "PTR-07",
    kind: "file",
    initialAgeDays: 0.4,
    pinned: false,
    tokens: 72,
    text: "src/index/cache_v3.rs :: normalize_symbol_intern_table",
    evidence: "lines 142–218",
  },
  {
    id: "DEC-08",
    kind: "decision",
    initialAgeDays: 24,
    pinned: false,
    tokens: 118,
    text: "Rollback appends a new snapshot pointing back; never rewrite history.",
    evidence: "src/ledger/commit.rs",
  },
  {
    id: "FND-11",
    kind: "finding",
    initialAgeDays: 12,
    pinned: false,
    tokens: 104,
    text: "Confined O_NOFOLLOW stat-skip prevents symlink escape on index.",
    evidence: "src/index/stat_skip.rs",
  },
];

/** Exact 256-entry integer decay table matching `src/core/heat.rs`. */
const DECAY_TABLE: readonly number[] = Array.from({ length: 256 }, (_, r) =>
  Math.round(1_000_000 * 2 ** (-r / 256)),
);

/** Computes deterministic integer heat (`0..=1000`) for `memory` at simulated `day` (`0..60`). */
export function computeHeatAtDay(memory: SampleMemory, day: number): number {
  if (memory.pinned) return 1000;
  const spec = MEMORY_KINDS[memory.kind];
  const ageMinutes = Math.max(0, Math.floor((day + memory.initialAgeDays) * 1440));
  const halfLifeMinutes = spec.halfLifeDays * 1440;
  const steps = Math.floor((ageMinutes * 256) / halfLifeMinutes);
  if (steps >= 16 * 256) return 0;
  const shift = Math.floor(steps / 256);
  const rem = steps % 256;
  const factor = DECAY_TABLE[rem] ?? 1_000_000;
  return Math.floor((spec.startHeat * factor) / (1_000_000 * 2 ** shift));
}

function compareId(a: RankedMemory, b: RankedMemory): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Packs the `cl100k_base` boot packet for `day`: pins first, then warm entries by descending heat. */
export function buildBootPacket(
  memories: readonly SampleMemory[],
  day: number,
  budgetTokens = BOOT_BUDGET_TOKENS,
): BootPacketState {
  const ranked: RankedMemory[] = memories.map((m) => ({
    ...m,
    heat: computeHeatAtDay(m, day),
  }));

  const pins = ranked.filter((m) => m.pinned).sort(compareId);
  const warm = ranked
    .filter((m) => !m.pinned && m.heat >= HEAT_FLOOR)
    .sort((a, b) => b.heat - a.heat || a.initialAgeDays - b.initialAgeDays || compareId(a, b));
  const cooled = ranked
    .filter((m) => !m.pinned && m.heat < HEAT_FLOOR)
    .sort((a, b) => b.heat - a.heat || compareId(a, b));

  const sent = [...pins, ...warm];
  const memoryTokens = sent.reduce((sum, item) => sum + item.tokens, 0);
  const averageHeat =
    ranked.length > 0
      ? Math.round(ranked.reduce((sum, item) => sum + item.heat, 0) / ranked.length)
      : 0;

  return {
    sent,
    cooled,
    usedTokens: Math.min(budgetTokens, BOOT_BASE_TOKENS + memoryTokens),
    budgetTokens,
    averageHeat,
  };
}

const HEAT_STOPS: readonly (readonly [number, string])[] = [
  [HEAT_FLOOR, "--heat-0"],
  [150, "--heat-1"],
  [350, "--heat-2"],
  [550, "--heat-3"],
  [750, "--heat-4"],
  [1000, "--heat-5"],
];

/** Returns a CSS OKLCH color-mix value interpolated across the 6-step thermal heat ramp. */
export function heatCssColor(heat: number): string {
  const first = HEAT_STOPS[0];
  const last = HEAT_STOPS[HEAT_STOPS.length - 1];
  if (!first || !last) return "var(--heat-3)";
  if (heat <= first[0]) return `var(${first[1]})`;
  if (heat >= last[0]) return `var(${last[1]})`;

  for (let i = 1; i < HEAT_STOPS.length; i += 1) {
    const low = HEAT_STOPS[i - 1];
    const high = HEAT_STOPS[i];
    if (!low || !high) continue;
    if (heat <= high[0]) {
      const share = Math.round(((heat - low[0]) / (high[0] - low[0])) * 100);
      return `color-mix(in oklch, var(${high[1]}) ${share}%, var(${low[1]}))`;
    }
  }
  return `var(${last[1]})`;
}

/** Derives cooling typography weight (`320..700`) and subtle tracking shift from heat (`0..1000`). */
export function heatTypography(heat: number): {
  readonly weight: number;
  readonly tracking: string;
  readonly opacity: number;
} {
  const warmth = heat < HEAT_FLOOR ? 0 : (heat / 1000) ** 0.85;
  const weight = Math.round(340 + warmth * 360);
  const trackingEm = (-0.028 * warmth + 0.01 * (1 - warmth)).toFixed(4);
  const opacity = Number((0.58 + warmth * 0.42).toFixed(3));
  return { weight, tracking: `${trackingEm}em`, opacity };
}
