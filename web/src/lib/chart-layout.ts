/**
 * Pure SVG geometry, callout pill placements, and hairline leader-line builders
 * for ParetoChart (Full 300–300k, Zoom Frontier 350–2,500, Paired A/B/C) and
 * VersionCurveChart (Merkle History Scaling 10 -> 500 snapshots). Zero React/DOM imports.
 */

export const PARETO_VIEW_BOX = { w: 880, h: 440 } as const;
export const PARETO_PLOT = { left: 84, right: 842, top: 64, bottom: 374 } as const;
export const PARETO_Y_TICKS = [0, 20, 40, 60, 80, 100] as const;
export const PARETO_PILL_H = 26;

export type CalloutSpec = {
  readonly pillX: number;
  readonly pillY: number;
  readonly text: string;
  readonly pillW: number;
  readonly markerDx?: number;
  readonly elbowX?: number;
};

export const FULL_CALLOUTS: Record<string, CalloutSpec> = {
  "v12-lean": { pillX: 136, pillY: 23, text: "v1.2 Lean · 414", pillW: 138 },
  "v12-rich": {
    pillX: 338,
    pillY: 23,
    text: "v1.2 Rich · 513",
    pillW: 138,
    markerDx: 14,
    elbowX: 245,
  },
  v11: { pillX: 297, pillY: 95, text: "v1.1 · 499", pillW: 102, markerDx: -2, elbowX: 206 },
  v10: { pillX: 297, pillY: 157, text: "v1.0 · 499", pillW: 102, elbowX: 206 },
  "v10-session": { pillX: 570, pillY: 95, text: "v1.0 Session", pillW: 118 },
  beads: { pillX: 378, pillY: 312, text: "Beads · 2.0k", pillW: 116 },
  "prose-handoff": { pillX: 512, pillY: 337, text: "Prose Handoff", pillW: 124 },
  "raw-plans": { pillX: 690, pillY: 337, text: "20 Raw Plans", pillW: 118, elbowX: 765 },
  "no-memory": { pillX: 794, pillY: 290, text: "No Memory", pillW: 96 },
};

export const ZOOM_CALLOUTS: Record<string, CalloutSpec> = {
  "v12-lean": { pillX: 162, pillY: 23, text: "v1.2 Lean · 414 tok", pillW: 168 },
  "v12-rich": {
    pillX: 376,
    pillY: 23,
    text: "v1.2 Rich · 513 tok",
    pillW: 168,
    markerDx: 7,
    elbowX: 274,
  },
  v11: { pillX: 350, pillY: 95, text: "v1.1 · 499 tok", pillW: 130, markerDx: -4, elbowX: 258 },
  v10: { pillX: 350, pillY: 157, text: "v1.0 · 499 tok", pillW: 130, elbowX: 258 },
  beads: { pillX: 648, pillY: 312, text: "Beads · 2,002 tok", pillW: 154 },
};

export const EXPERIMENT_CALLOUTS: Record<string, CalloutSpec> = {
  "arm-c": {
    pillX: 466,
    pillY: 114,
    text: "Arm C · Engram v1.0 (25.1k)",
    pillW: 228,
    elbowX: 338,
  },
  "arm-b": {
    pillX: 612,
    pillY: 166,
    text: "Arm B · No Memory (230.6k)",
    pillW: 220,
    elbowX: 738,
  },
  "arm-a": { pillX: 328, pillY: 208, text: "Arm A · Prose (14.8k)", pillW: 184, elbowX: 224 },
};

/** Builds a clean straight or elbow SVG leader path from marker `(mx, my)` to its callout pill. */
export function buildLeaderPath(mx: number, my: number, spec: CalloutSpec): string {
  const halfW = spec.pillW / 2;
  const halfH = PARETO_PILL_H / 2;
  const leftEdge = spec.pillX - halfW;
  const rightEdge = spec.pillX + halfW;

  let tx = spec.pillX;
  let ty = spec.pillY;

  if (leftEdge > mx + 12) {
    tx = leftEdge;
  } else if (rightEdge < mx - 12) {
    tx = rightEdge;
  } else if (spec.pillY < my) {
    tx = mx;
    ty = spec.pillY + halfH;
  } else {
    tx = mx;
    ty = spec.pillY - halfH;
  }

  if (spec.elbowX !== undefined) {
    return `M ${mx.toFixed(1)} ${my.toFixed(1)} L ${spec.elbowX.toFixed(1)} ${ty.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`;
  }
  return `M ${mx.toFixed(1)} ${my.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`;
}

export const SCALE_VB = { w: 580, h: 360 } as const;
export const SCALE_PLOT = { left: 64, right: 556, top: 36, bottom: 294 } as const;
export const SCALE_Y_TICKS = [0, 30, 50, 90, 120] as const;

export type ScaleLabelLayout = {
  readonly p95X: number;
  readonly p95Y: number;
  readonly p95Anchor: "start" | "middle" | "end";
  readonly p95Leader: readonly [number, number, number, number];
  readonly p50X: number;
  readonly p50Y: number;
  readonly p50Anchor: "start" | "middle" | "end";
  readonly p50Leader?: readonly [number, number, number, number];
};

/** Returns non-overlapping label + hairline leader placements for each Merkle snapshot depth. */
export function getScaleLabelLayout(
  snapshots: number,
  x: number,
  y95: number,
  y50: number,
): ScaleLabelLayout {
  if (snapshots === 10) {
    return {
      p95X: 70,
      p95Y: 204,
      p95Anchor: "start",
      p95Leader: [x, y95 - 5, x, 207],
      p50X: 72,
      p50Y: 263,
      p50Anchor: "start",
      p50Leader: [x, y50 + 7, x, 251],
    };
  }
  if (snapshots === 100) {
    return {
      p95X: x,
      p95Y: 169,
      p95Anchor: "middle",
      p95Leader: [x, y95 - 5, x, 174],
      p50X: x + 18,
      p50Y: 249,
      p50Anchor: "start",
      p50Leader: [x + 4, y50 + 6, x + 15, 243],
    };
  }
  return {
    p95X: x - 14,
    p95Y: 130,
    p95Anchor: "end",
    p95Leader: [x - 3, y95 - 4, x - 11, 134],
    p50X: x + 13,
    p50Y: 166,
    p50Anchor: "start",
  };
}
