/** Pure layout for the tokens-against-time plot: scales, frontier path and series styling. */

import {
  ABLATION_EVOLUTION_POINTS,
  type BenchmarkDatasetId,
  computeParetoFrontier,
  getDataset,
  MODEL_TRAJECTORIES,
  niceAxisMax,
  type ParetoArm,
  type ParetoPoint,
} from "../lib/benchmark-data.ts";

export type PlotView = BenchmarkDatasetId | "path";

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
  const width = Math.min(920, Math.max(280, available));
  const compact = width < 560;
  return {
    width,
    height: compact ? 340 : 460,
    left: compact ? 40 : 58,
    right: compact ? 14 : 24,
    top: 20,
    bottom: 48,
  };
}

export type Placed = ParetoPoint & { readonly x: number; readonly y: number };

/** The radius of a point's tap target, in plot units. */
export const HIT_RADIUS = 16;

/** The nearest point within reach, so overlapping tap targets cannot shadow each other. */
export function pointAt(points: readonly Placed[], x: number, y: number): Placed | undefined {
  const gap = (p: Placed) => Math.hypot(p.x - x, p.y - y);
  return points.filter((p) => gap(p) <= HIT_RADIUS).sort((a, b) => gap(a) - gap(b))[0];
}

export type PlotLayout = {
  readonly frame: Frame;
  readonly points: readonly Placed[];
  readonly xTicks: readonly { readonly value: number; readonly at: number }[];
  readonly yTicks: readonly { readonly value: number; readonly at: number }[];
  readonly frontier: string;
  readonly paths: readonly { readonly id: string; readonly label: string; readonly d: string }[];
};

function ticks(max: number, place: (value: number) => number) {
  return [0, 0.25, 0.5, 0.75, 1].map((share) => ({ value: max * share, at: place(max * share) }));
}

export function plotLayout(view: PlotView, frame: Frame): PlotLayout {
  const source = view === "path" ? ABLATION_EVOLUTION_POINTS : getDataset(view).paretoPoints;
  const maxTokens = niceAxisMax(Math.max(...source.map((p) => p.tokens)));
  const maxSeconds = niceAxisMax(Math.max(...source.map((p) => p.wallSeconds)));
  const x = (tokens: number) =>
    frame.left + (tokens / maxTokens) * (frame.width - frame.left - frame.right);
  const y = (seconds: number) =>
    frame.height -
    frame.bottom -
    (seconds / maxSeconds) * (frame.height - frame.top - frame.bottom);
  // On a phone the labels around the baselines crowd each other, so two of them move.
  const compact = frame.width < 560;
  const moved: Partial<Record<ParetoArm, "br" | "tl">> = { "engram-v14": "br", handoff: "tl" };
  const points = source.map((p) => {
    const placed = { ...p, x: x(p.tokens), y: y(p.wallSeconds) };
    const labelPos = compact ? moved[p.arm] : undefined;
    return labelPos ? { ...placed, labelPos } : placed;
  });

  const front = computeParetoFrontier(source);
  const first = front[0];
  const last = front[front.length - 1];
  let frontier = first ? `M${x(first.tokens)},${frame.top}V${y(first.wallSeconds)}` : "";
  for (const point of front.slice(1)) frontier += `H${x(point.tokens)}V${y(point.wallSeconds)}`;
  if (last) frontier += `H${frame.width - frame.right}`;

  const paths =
    view === "path"
      ? MODEL_TRAJECTORIES.map((path) => {
          const stops = path.pointIds.map((id) => points.find((p) => p.id === id));
          const d = stops.reduce(
            (acc, p, i) => (p ? `${acc}${i ? "L" : "M"}${p.x},${p.y}` : acc),
            "",
          );
          return { id: path.id, label: path.modelLabel, d };
        })
      : [];

  return {
    frame,
    points,
    xTicks: ticks(maxTokens, x),
    yTicks: ticks(maxSeconds, y),
    frontier,
    paths,
  };
}

export function labelOffset(anchor: ParetoPoint["labelPos"]): {
  dx: number;
  dy: number;
  end: boolean;
} {
  switch (anchor) {
    case "tl":
      return { dx: -11, dy: -10, end: true };
    case "bl":
      return { dx: -11, dy: 20, end: true };
    case "br":
      return { dx: 11, dy: 20, end: false };
    default:
      return { dx: 11, dy: -10, end: false };
  }
}
