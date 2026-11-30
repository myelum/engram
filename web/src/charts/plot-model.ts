/** Pure layout for the Pareto scatter: log token scale, frontier, quadrant and label placement. */

import type {
  ReleaseArm,
  ReleaseModelId,
  ReleaseModelResult,
} from "../lib/release-benchmark-data.ts";

export const SHORT_MODEL_NAMES: Readonly<Record<ReleaseModelId, string>> = {
  deepseek: "DeepSeek",
  qwen: "Qwen",
};

const MODELS: readonly ReleaseModelId[] = ["deepseek", "qwen"];

/** The points nothing beats on both fewer tokens and less time, fewest tokens first. */
export function computeParetoFrontier<
  T extends { readonly tokens: number; readonly wallSeconds: number },
>(points: readonly T[]): T[] {
  const sorted = [...points].sort((a, b) => a.tokens - b.tokens || a.wallSeconds - b.wallSeconds);
  let best = Number.POSITIVE_INFINITY;
  return sorted.filter((point) => {
    if (point.wallSeconds >= best) return false;
    best = point.wallSeconds;
    return true;
  });
}

export type Frame = {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
};

/** The plot's drawing box for a container this wide: one SVG unit is one CSS pixel. */
export function plotFrame(available: number): Frame {
  const width = Math.min(1080, Math.max(280, available));
  const compact = width < 560;
  return {
    width,
    height: compact ? 430 : 500,
    left: compact ? 40 : 58,
    right: compact ? 8 : 24,
    top: 16,
    bottom: 48,
  };
}

export type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type Placed = ReleaseModelResult & {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly label: Box;
  /** False when no free spot was found for the label. */
  readonly clear: boolean;
  /** The label sits away from its point and needs a line back to it. */
  readonly leader: boolean;
  readonly onFrontier: boolean;
};

type Tick = { readonly value: number; readonly at: number };

export type PlotLayout = {
  readonly frame: Frame;
  readonly points: readonly Placed[];
  readonly xTicks: readonly Tick[];
  readonly yTicks: readonly Tick[];
  /** One staircase per model; models are never pooled. */
  readonly frontiers: readonly { readonly model: ReleaseModelId; readonly path: string }[];
  /** The lines' straight pieces as thin boxes, which labels avoid. */
  readonly frontierSegments: readonly Box[];
  /** At or below the median of the shown points on both axes. */
  readonly quadrant: Box;
  /** Where the shaded area's name is written. */
  readonly caption: Box;
};

/** The radius within which a pointer or tap picks a point. */
export const HIT_RADIUS = 22;

/** The nearest point within reach, so overlapping tap targets cannot shadow each other. */
export function pointAt(points: readonly Placed[], x: number, y: number): Placed | undefined {
  const gap = (p: Placed) => Math.hypot(p.x - x, p.y - y);
  return points.filter((p) => gap(p) <= HIT_RADIUS).sort((a, b) => gap(a) - gap(b))[0];
}

/** Which tooltip is open after the pointer moves or leaves. */
export function tooltipAfterPointer(
  hit: string | undefined,
  focused: string | undefined,
  shown: string | null,
): string | null {
  // Empty space falls back to the focused point, unless its tooltip was dismissed.
  return hit ?? (shown === null ? null : (focused ?? null));
}

/** Names used on the plot. Full names do not fit a phone, so the legend maps the last two. */
export const SHORT_ARMS: Readonly<Record<ReleaseArm, readonly [wide: string, compact: string]>> = {
  engram: ["1.5.0", "1.5"],
  previous: ["1.4.0", "1.4"],
  handoff: ["Handoff", "Handoff"],
  scratch: ["Scratch", "Scratch"],
};

/** The direct label: arm, model when there is room, and the pass count if any run failed. */
function labelText(row: ReleaseModelResult, compact: boolean): string {
  const name = SHORT_ARMS[row.arm][compact ? 1 : 0];
  const model = compact ? "" : ` ${SHORT_MODEL_NAMES[row.model]}`;
  const failed = row.passed < row.runs ? ` ✕${row.passed}/${row.runs}` : "";
  return `${name}${model}${failed}`;
}

export function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

const LABEL_HEIGHT = 15;
const CHARACTER_WIDTH = 6.9;
/** Distances from point to label; past the first, a leader line is drawn. */
const GAPS = [10, 20, 32, 46, 62] as const;
/** Directions tried in order, as -1, 0 or 1 steps along x and y. */
const SIDES = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 1],
  [-1, -1],
  [-1, 1],
] as const;
/** Above or below, starting at the point: for points hard against the left edge. */
const EDGE_ROWS = [-1, 1] as const;

type Spot = { readonly x: number; readonly y: number };

function candidate(at: Spot, width: number, side: (typeof SIDES)[number], gap: number): Box {
  const [h, v] = side;
  const reach = h && v ? gap * 0.7 : gap;
  return {
    x: at.x + h * reach - (h < 0 ? width : h === 0 ? width / 2 : 0),
    y: at.y + v * reach - (v < 0 ? LABEL_HEIGHT : v === 0 ? LABEL_HEIGHT / 2 : 0),
    width,
    height: LABEL_HEIGHT,
  };
}

function placeLabel(at: Spot, text: string, frame: Frame, taken: readonly Box[]) {
  const width = text.length * CHARACTER_WIDTH + 2;
  const fits = (box: Box) =>
    box.x >= frame.left &&
    box.x + box.width <= frame.width - frame.right &&
    box.y >= frame.top &&
    box.y + box.height <= frame.height - frame.bottom &&
    !taken.some((other) => overlaps(box, other));
  for (const gap of GAPS) {
    const beside = SIDES.map((side) => candidate(at, width, side, gap));
    const edged = EDGE_ROWS.map((v) => ({
      ...candidate(at, width, [0, v], gap),
      x: at.x - 8,
    }));
    const label = [...beside, ...edged].find(fits);
    if (label) return { label, clear: true, leader: gap > GAPS[0] };
  }
  return { label: candidate(at, width, SIDES[0], GAPS[0]), clear: false, leader: false };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return ((sorted[Math.floor(mid)] ?? 0) + (sorted[Math.ceil(mid) - 1] ?? 0)) / 2;
}

/** Round token counts inside the log domain, thinned so their labels never touch. */
function tokenTicks(low: number, high: number, place: (value: number) => number): Tick[] {
  const ticks: Tick[] = [];
  for (let decade = 10 ** Math.floor(Math.log10(low)); decade <= high; decade *= 10) {
    for (const step of [1, 1.5, 2, 3, 4, 5, 7]) {
      const value = step * decade;
      const at = place(value);
      const last = ticks[ticks.length - 1];
      if (value >= low && value <= high && (!last || at - last.at >= 40)) ticks.push({ value, at });
    }
  }
  return ticks;
}

/** Linear seconds with round steps; the axis need not start at zero in a scatter. */
function secondsAxis(seconds: readonly number[]) {
  const span = Math.max(...seconds) - Math.min(...seconds);
  const step = [2, 5, 10, 20, 50].find((s) => span / s <= 5) ?? 100;
  const floor = Math.max(0, Math.floor((Math.min(...seconds) - span * 0.15) / step) * step);
  const ceiling = Math.ceil((Math.max(...seconds) + span * 0.08) / step) * step;
  return { step, floor, ceiling };
}

type Scales = { readonly x: (tokens: number) => number; readonly y: (seconds: number) => number };

function markerBoxes(rows: readonly ReleaseModelResult[], { x, y }: Scales): Box[] {
  return rows.map((r) => ({
    x: x(r.tokens) - 8,
    y: y(r.wallSeconds) - 8,
    width: 16,
    height: 16,
  }));
}

/** Positions from `start` to `end`, ends first, then every few pixels between them. */
function steps(start: number, end: number): number[] {
  const between = Array.from({ length: Math.max(0, Math.floor((end - start) / 6)) }, (_, i) => {
    return start + (i + 1) * 6;
  });
  return [start, end, ...between];
}

/**
 * The first spot in the shaded area, lowest and cornered first, where its name covers no point,
 * preferring one the frontier lines also leave free. A narrow plot gives the name two lines.
 */
function captionSpot(
  quadrant: Box,
  frame: Frame,
  markers: readonly Box[],
  lines: readonly Box[],
): Box {
  const [width, height] = frame.width < 560 ? [94, 36] : [162, 22];
  const right = Math.max(quadrant.x, quadrant.x + quadrant.width - width);
  const bottom = quadrant.y + quadrant.height - height;
  const spots = [bottom, quadrant.y]
    .concat(steps(quadrant.y, bottom).reverse())
    .flatMap((y) => steps(quadrant.x, right).map((x) => ({ x, y, width, height })));
  const free = (box: Box, taken: readonly Box[]) => !taken.some((other) => overlaps(box, other));
  const clear = spots.filter((box) => free(box, markers));
  const preferred = clear.find((box) => free(box, lines)) ?? clear[0];
  return preferred ?? { x: quadrant.x, y: bottom, width, height };
}

/** Gives each row a label spot that avoids markers, the given obstacles and other labels. */
function placePoints(
  rows: readonly ReleaseModelResult[],
  frame: Frame,
  { x, y }: Scales,
  obstacles: readonly Box[],
) {
  const compact = frame.width < 560;
  const front = MODELS.flatMap((model) =>
    computeParetoFrontier(rows.filter((r) => r.model === model)),
  );
  const taken: Box[] = [...markerBoxes(rows, { x, y }), ...obstacles];
  const near = (a: ReleaseModelResult, b: ReleaseModelResult) =>
    Math.hypot(x(a.tokens) - x(b.tokens), y(a.wallSeconds) - y(b.wallSeconds)) < 70;
  const crowd = (row: ReleaseModelResult) => rows.filter((other) => near(row, other)).length;
  const placed = new Map<ReleaseModelResult, Placed>();
  // The most crowded points choose their label spot first.
  for (const row of [...rows].sort((a, b) => crowd(b) - crowd(a))) {
    const at = { x: x(row.tokens), y: y(row.wallSeconds) };
    const text = labelText(row, compact);
    const spot = placeLabel(at, text, frame, taken);
    taken.push(spot.label);
    const id = `${row.model}-${row.arm}`;
    placed.set(row, { ...row, ...at, ...spot, id, text, onFrontier: front.includes(row) });
  }
  return rows.flatMap((r) => placed.get(r) ?? []);
}

/** The corners of a staircase through the frontier: nothing beats this line on both axes. */
function frontierCorners(rows: readonly ReleaseModelResult[], frame: Frame, { x, y }: Scales) {
  const front = computeParetoFrontier(rows);
  const corners = front.flatMap((p, i) => {
    const before = front[i - 1];
    const turn = { x: x(p.tokens), y: before ? y(before.wallSeconds) : frame.top };
    return [turn, { x: turn.x, y: y(p.wallSeconds) }];
  });
  const last = corners[corners.length - 1];
  return last ? [...corners, { x: frame.width - frame.right, y: last.y }] : [];
}

function segmentBoxes(corners: readonly Spot[]): Box[] {
  return corners.slice(1).map((to, i) => {
    const from = corners[i] ?? to;
    return {
      x: Math.min(from.x, to.x) - 2,
      y: Math.min(from.y, to.y) - 2,
      width: Math.abs(to.x - from.x) + 4,
      height: Math.abs(to.y - from.y) + 4,
    };
  });
}

export function plotLayout(rows: readonly ReleaseModelResult[], frame: Frame): PlotLayout {
  const tokens = rows.map((r) => r.tokens);
  const seconds = rows.map((r) => r.wallSeconds);
  const low = Math.min(...tokens) / 1.2;
  const high = Math.max(...tokens) * 1.2;
  const { step, floor, ceiling } = secondsAxis(seconds);
  const right = frame.width - frame.right;
  const bottom = frame.height - frame.bottom;
  const scales: Scales = {
    x: (value) =>
      frame.left + (Math.log(value / low) / Math.log(high / low)) * (right - frame.left),
    y: (value) => bottom - ((value - floor) / (ceiling - floor)) * (bottom - frame.top),
  };
  const midY = scales.y(median(seconds));
  const staircases = MODELS.map((model) => {
    const own = rows.filter((r) => r.model === model);
    return { model, corners: frontierCorners(own, frame, scales) };
  });
  const frontierSegments = staircases.flatMap((s) => segmentBoxes(s.corners));
  const yTicks: Tick[] = [];
  for (let value = floor; value <= ceiling; value += step) {
    yTicks.push({ value, at: scales.y(value) });
  }

  const quadrant = {
    x: frame.left,
    y: midY,
    width: scales.x(median(tokens)) - frame.left,
    height: bottom - midY,
  };
  const caption = captionSpot(quadrant, frame, markerBoxes(rows, scales), frontierSegments);

  return {
    frame,
    caption,
    points: placePoints(rows, frame, scales, [caption, ...frontierSegments]),
    xTicks: tokenTicks(low, high, scales.x),
    yTicks,
    frontiers: staircases.map(({ model, corners }) => ({
      model,
      path: corners.map((c, i) => `${i ? "L" : "M"}${c.x},${c.y}`).join(""),
    })),
    frontierSegments,
    quadrant,
  };
}
