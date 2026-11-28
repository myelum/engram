/**
 * Pure Pareto frontier dataset, dominance solver, percentage helpers, and SVG scale mappers
 * for the Empirical Benchmarks showcase (40-crate Rust monorepo, 4,582 files, 196 tickets).
 * Zero React/DOM imports; zero fabricated values or host paths.
 */

export type ParetoViewId = "guarantees" | "ab-experiment";

export type ParetoPoint = {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly category: "baseline" | "legacy" | "engram" | "frontier-leader";
  readonly xTokens: number;
  readonly yPercent: number;
  readonly primaryMetric: string;
  readonly secondaryMetric: string;
  readonly guaranteesLabel: string;
  readonly summary: string;
  readonly notes: readonly string[];
  readonly labelDx: number;
  readonly labelDy: number;
  readonly labelAnchor: "start" | "middle" | "end";
};

export type ParetoViewConfig = {
  readonly id: ParetoViewId;
  readonly label: string;
  readonly points: readonly ParetoPoint[];
  readonly defaultSelectedId: string;
  readonly domainX: readonly [number, number];
  readonly xTicks: readonly number[];
  readonly xAxisLabel: string;
  readonly yAxisLabel: string;
  readonly optimalCallout: string;
  readonly methodology: string;
};

/** View A: Context tokens (log10) vs Machine-Verified Continuity Guarantees (0..5 -> 0..100%). */
export const PARETO_GUARANTEES_POINTS: readonly ParetoPoint[] = [
  {
    id: "v12-lean",
    label: "Engram v1.2 Lean Boot",
    shortLabel: "v1.2 Lean",
    category: "frontier-leader",
    xTokens: 414,
    yPercent: 100,
    primaryMetric: "414 tok (--max-tokens 600)",
    secondaryMetric: "32.1 ms cold CLI · 0.27 s warm index",
    guaranteesLabel: "5 / 5 verified guarantees (100%)",
    summary:
      "Lean worker boot packet on 196 live tickets with all 5 machine-checked invariants intact.",
    notes: [
      "Merkle CAS + blob-verified L2 + epoch leases + cl100k cap + structured handoffs",
      "−99.8% vs 180,432 raw plan tokens; 4,582 indexed files on 1.93 MiB ledger",
    ],
    labelDx: 0,
    labelDy: -16,
    labelAnchor: "start",
  },
  {
    id: "v12-rich",
    label: "Engram v1.2 Rich Boot",
    shortLabel: "v1.2 Rich",
    category: "frontier-leader",
    xTokens: 513,
    yPercent: 100,
    primaryMetric: "513 tok live boot (2.0 KB)",
    secondaryMetric: "31.9 ms ready · 63.1 ms recall · 10.1 KiB/ticket",
    guaranteesLabel: "5 / 5 guarantees + 5 ready stories + 8 KiB notes",
    summary:
      "Default 4,096-token budget (32,768 ceiling) delivering 5 ready stories and live handoff in 513 measured tokens.",
    notes: [
      "351× smaller than 20 raw markdown plans (180,432 tok)",
      "48.8× denser per ticket than Beads (10.1 vs 493 KiB/ticket)",
    ],
    labelDx: 24,
    labelDy: 4,
    labelAnchor: "start",
  },
  {
    id: "v11",
    label: "Engram v1.1 (gix + v3 + Handoffs)",
    shortLabel: "v1.1",
    category: "engram",
    xTokens: 499,
    yPercent: 100,
    primaryMetric: "499 tok boot + live latestHandoff",
    secondaryMetric: "0.22 s warm index (85×) · 53.3 MiB v3 cache",
    guaranteesLabel: "5 / 5 verified guarantees (100%)",
    summary:
      "Direct gix indexer and v3 cache cut warm indexing by 98.8% and added structured clean-session handoffs.",
    notes: [
      "Cold index 6.45 s (−90.8% vs v1.0); v3 cache 3.6× smaller than v1.0",
      "Introduced atomic ticket.patch and handoff-save checkpoints",
    ],
    labelDx: 24,
    labelDy: 24,
    labelAnchor: "start",
  },
  {
    id: "v10",
    label: "Engram v1.0 (Arm C Baseline)",
    shortLabel: "v1.0",
    category: "engram",
    xTokens: 499,
    yPercent: 80,
    primaryMetric: "499 tok boot cap (25,060 full session)",
    secondaryMetric: "12.36 s wall · 6 tool calls · 0 timeouts",
    guaranteesLabel: "4 / 5 verified guarantees (80%)",
    summary:
      "Initial v1.0 release with Merkle CAS, blob-verified L2 spans, epoch leases, and cl100k packing (pre-handoff).",
    notes: [
      "77.8% exact pass rate (7/9) in paired A/B/C resume experiment",
      "Lacked structured clean-session handoff checkpointing until v1.1",
    ],
    labelDx: 14,
    labelDy: 4,
    labelAnchor: "start",
  },
  {
    id: "beads",
    label: "Beads (External Dolt Graph)",
    shortLabel: "Beads",
    category: "legacy",
    xTokens: 2002,
    yPercent: 20,
    primaryMetric: "2,002 tok (bd ready --json · 8.0 KB)",
    secondaryMetric: "118.0 ms CLI · 26.0 MiB for 54 issues",
    guaranteesLabel: "1 / 5 verified guarantees (20%)",
    summary:
      "Persistent Story DAG only — no blob-hashed L2 recall, epoch lease fences, cl100k packer, or drift-checked handoffs.",
    notes: [
      "493 KiB per issue store footprint (48.8× heavier than Engram v1.2 ledger)",
      "3.7× slower ready query than Engram v1.2 (118.0 ms vs 31.9 ms)",
    ],
    labelDx: 12,
    labelDy: 4,
    labelAnchor: "start",
  },
  {
    id: "prose-handoff",
    label: "Manual Prose Handoff (Arm A)",
    shortLabel: "Prose Handoff",
    category: "baseline",
    xTokens: 14812,
    yPercent: 0,
    primaryMetric: "14,812 prompt tok (1,529 uncached)",
    secondaryMetric: "7.32 s wall · 4 tool calls · ~320 tok note",
    guaranteesLabel: "0 / 5 machine-checked guarantees (0%)",
    summary:
      "Fast while freshly authored (66.7% literal / 100% semantic pass), but silently drifts across hours with zero verification.",
    notes: [
      "No Merkle CAS, no span hash check, no lease fence, no token packer",
      "Relies entirely on manual author discipline before session compaction",
    ],
    labelDx: 0,
    labelDy: -16,
    labelAnchor: "middle",
  },
  {
    id: "v10-session",
    label: "Engram v1.0 Full Session (Arm C)",
    shortLabel: "v1.0 Session",
    category: "engram",
    xTokens: 25060,
    yPercent: 80,
    primaryMetric: "25,060 total session prompt tok",
    secondaryMetric: "2,916 uncached · 12.36 s · 6 calls",
    guaranteesLabel: "4 / 5 verified guarantees (80%)",
    summary:
      "Complete multi-turn Arm C resume session cost including live CLI tool calls — 89.1% cheaper than cold rediscovery.",
    notes: [
      "77.8% exact pass rate (7/9) with 0 timeouts across 9 tasks",
      "Includes tool-call turns beyond the 499-token initial boot packet",
    ],
    labelDx: 0,
    labelDy: -14,
    labelAnchor: "middle",
  },
  {
    id: "raw-plans",
    label: "Raw Markdown Plans (20 Active)",
    shortLabel: "20 Raw Plans",
    category: "baseline",
    xTokens: 180432,
    yPercent: 0,
    primaryMetric: "180,432 raw plan tokens (722 KB)",
    secondaryMetric: "Unpacked prose corpus baseline",
    guaranteesLabel: "0 / 5 verified guarantees (0%)",
    summary:
      "Loading 20 active markdown plan files raw saturates a 200k-token context window before a single tool call runs.",
    notes: [
      "Engram v1.2 live boot (513 tok) compresses this footprint by 99.7%",
      "No freshness checks against modified workspace files",
    ],
    labelDx: -10,
    labelDy: -16,
    labelAnchor: "end",
  },
  {
    id: "no-memory",
    label: "No Memory (Arm B — Cold Rediscover)",
    shortLabel: "No Memory",
    category: "baseline",
    xTokens: 230617,
    yPercent: 0,
    primaryMetric: "230,617 prompt tok (28,700 uncached)",
    secondaryMetric: "47.30 s wall · 30 tool calls · 2 timeouts",
    guaranteesLabel: "0 / 5 verified guarantees (0%)",
    summary:
      "Starting cold without memory forces 30 exploratory tool calls, burns 230k prompt tokens, and hits 55.6% exact pass (5/9).",
    notes: [
      "9.2× higher prompt cost than Engram Arm C session (230,617 vs 25,060)",
      "2 of 9 tasks timed out during cold codebase rediscovery",
    ],
    labelDx: 0,
    labelDy: -40,
    labelAnchor: "end",
  },
];

/** View B: Paired A/B/C Experiment (27 Runs) — 100% raw experimental axes. */
export const PARETO_EXPERIMENT_POINTS: readonly ParetoPoint[] = [
  {
    id: "arm-a",
    label: "Arm A · Manual Prose Handoff",
    shortLabel: "Arm A · Prose",
    category: "baseline",
    xTokens: 14812,
    yPercent: 66.7,
    primaryMetric: "14,812 median prompt tok (1,529 uncached)",
    secondaryMetric: "7.32 s median wall · 4 tool calls",
    guaranteesLabel: "66.7% literal exact pass (6/9) · 100% semantic while fresh",
    summary:
      "Fastest wall clock when handoff prose is freshly written, but misses literal identifiers and silently decays as code moves.",
    notes: [
      "~320-token human-authored prose summary injected at session start",
      "0 / 5 machine-checked invariants; drifts across multi-hour sprints",
    ],
    labelDx: 14,
    labelDy: 18,
    labelAnchor: "start",
  },
  {
    id: "arm-c",
    label: "Arm C · Engram v1.0 CLI",
    shortLabel: "Arm C · Engram v1.0",
    category: "frontier-leader",
    xTokens: 25060,
    yPercent: 77.8,
    primaryMetric: "25,060 median prompt tok (2,916 uncached)",
    secondaryMetric: "12.36 s median wall · 6 tool calls · 0 timeouts",
    guaranteesLabel: "77.8% literal exact pass (7/9) · Highest accuracy",
    summary:
      "Highest literal exact-match accuracy across all 27 paired runs with zero timeouts and −89.1% fewer prompt tokens than cold start.",
    notes: [
      "Tested before v1.1 structured handoffs and v1.2 4K rich boot",
      "3.8× faster wall time and 5× fewer tool calls than No Memory",
    ],
    labelDx: 14,
    labelDy: -10,
    labelAnchor: "start",
  },
  {
    id: "arm-b",
    label: "Arm B · No Memory (Cold Start)",
    shortLabel: "Arm B · No Memory",
    category: "baseline",
    xTokens: 230617,
    yPercent: 55.6,
    primaryMetric: "230,617 median prompt tok (28,700 uncached)",
    secondaryMetric: "47.30 s median wall · 30 tool calls · 2 timeouts",
    guaranteesLabel: "55.6% literal exact pass (5/9) · Strictly dominated",
    summary:
      "Strictly dominated on both cost and accuracy: 9.2× more prompt tokens than Engram while delivering the lowest pass rate.",
    notes: [
      "2 timeouts out of 9 paired tasks during cold exploration",
      "5× more tool calls than Arm C (30 vs 6)",
    ],
    labelDx: -14,
    labelDy: -14,
    labelAnchor: "end",
  },
];

export const PARETO_VIEWS: Record<ParetoViewId, ParetoViewConfig> = {
  guarantees: {
    id: "guarantees",
    label: "Context vs. Guarantees",
    points: PARETO_GUARANTEES_POINTS,
    defaultSelectedId: "v12-rich",
    domainX: [300, 300_000],
    xTicks: [300, 1000, 10_000, 100_000, 300_000],
    xAxisLabel: "Context / Session Tokens (log₁₀ scale — lower is cheaper)",
    yAxisLabel: "Verified Guarantees (%)",
    optimalCallout: "↖ Optimal: lower tokens, higher verification",
    methodology:
      "5 machine-enforced guarantees (20% each): persistent Story DAG, Merkle CAS snapshots, blob-verified L2 spans, epoch lease fences + cl100k budget cap, and drift-checked handoffs.",
  },
  "ab-experiment": {
    id: "ab-experiment",
    label: "Paired A/B/C (27 Runs)",
    points: PARETO_EXPERIMENT_POINTS,
    defaultSelectedId: "arm-c",
    domainX: [8_000, 350_000],
    xTicks: [10_000, 25_000, 100_000, 250_000],
    xAxisLabel: "Median Total Prompt Tokens (log₁₀ scale — lower is cheaper)",
    yAxisLabel: "Exact Pass Rate (%)",
    optimalCallout: "↖ Optimal: fewer prompt tokens, higher pass rate",
    methodology:
      "27 paired cold-resume trials (9 tasks × 3 arms) on a 40-crate Rust monorepo. Arm A prose hits 100% semantic pass while fresh (66.7% literal); Arm C Engram v1.0 hits 77.8% literal with 0 timeouts.",
  },
};

/**
 * Computes the strict non-dominated Pareto frontier where lower X (tokens) and higher Y (%)
 * dominate. Returns frontier points sorted ascending by `xTokens`.
 */
export function computeParetoFrontier(points: readonly ParetoPoint[]): readonly ParetoPoint[] {
  const sorted = [...points].sort((a, b) => a.xTokens - b.xTokens || b.yPercent - a.yPercent);
  const frontier: ParetoPoint[] = [];

  for (const candidate of sorted) {
    const dominated = sorted.some(
      (other) =>
        other.id !== candidate.id &&
        other.xTokens <= candidate.xTokens &&
        other.yPercent >= candidate.yPercent &&
        (other.xTokens < candidate.xTokens || other.yPercent > candidate.yPercent),
    );
    if (!dominated) {
      frontier.push(candidate);
    }
  }

  return frontier;
}

/** Computes exact percentage reduction from `baseline` to `improved` (positive means reduction). */
export function percentReduction(baseline: number, improved: number): number {
  if (baseline <= 0) return 0;
  return ((baseline - improved) / baseline) * 100;
}

/** Computes percentage share `part / total * 100`. */
export function percentShare(part: number, total: number): number {
  if (total <= 0) return 0;
  return (part / total) * 100;
}

/** Maps a positive value on a base-10 logarithmic domain into `[rangeMin, rangeMax]`. */
export function mapLog10(
  value: number,
  domainMin: number,
  domainMax: number,
  rangeMin: number,
  rangeMax: number,
): number {
  const safeVal = Math.max(domainMin, Math.min(domainMax, value));
  const lo = Math.log10(domainMin);
  const hi = Math.log10(domainMax);
  if (hi <= lo) return rangeMin;
  const t = (Math.log10(safeVal) - lo) / (hi - lo);
  return rangeMin + t * (rangeMax - rangeMin);
}

/** Maps a numeric value on a linear domain into `[rangeMin, rangeMax]`. */
export function mapLinear(
  value: number,
  domainMin: number,
  domainMax: number,
  rangeMin: number,
  rangeMax: number,
): number {
  if (domainMax === domainMin) return rangeMin;
  const t = (value - domainMin) / (domainMax - domainMin);
  return rangeMin + t * (rangeMax - rangeMin);
}

/** Builds an orthogonal step-frontier SVG path connecting Pareto-optimal points (left to right). */
export function buildParetoStepPath(
  coords: readonly { readonly x: number; readonly y: number }[],
): string {
  const first = coords[0];
  if (!first) return "";
  let d = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 1; i < coords.length; i += 1) {
    const curr = coords[i];
    const prev = coords[i - 1];
    if (!curr || !prev) continue;
    d += ` L ${curr.x.toFixed(1)} ${prev.y.toFixed(1)} L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }
  return d;
}

/** Formats compact token ticks for log-scale axes (e.g. `1k`, `10k`, `100k`). */
export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(tokens);
}
