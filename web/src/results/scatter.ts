/** Every model against its own fresh start: prompt tokens across, wall time up, both as shares. */

import { byId, clamp } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import { type Cell, MODEL_RUNS, type ModelRun, type SuiteId } from "../lib/rounds.ts";
import { type Mode, moving } from "../motion.ts";
import { armName, baseline, type View } from "./data.ts";

const L = 42;
const R = 12;
const T = 20;
const B = 40;
const ZONE = "reads less, ends sooner";
/** By priority: a tick too close to one before it is left out. */
const TICKS = [1, 0.5, 2, 0.25, 4, 0.75, 1.5, 3];

type Attrs = Readonly<Record<string, string | number>>;
type Box = readonly [number, number, number, number];
type Range = readonly [number, number];

type Point = {
  readonly model: ModelRun;
  readonly arm: "engram" | "handoff";
  readonly cell: Cell;
  /** Prompt tokens and wall time as shares of the same model's fresh start. */
  readonly x: number;
  readonly y: number;
};

type Scale = {
  readonly W: number;
  readonly H: number;
  readonly xs: Range;
  readonly ys: Range;
  readonly X: (share: number) => number;
  readonly Y: (share: number) => number;
};

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Attrs,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent?.appendChild(node);
  return node;
}

function label(svg: Element, x: number, y: number, words: string, attrs: Attrs = {}): void {
  el("text", { x, y, ...attrs }, svg).textContent = words;
}

/** The written handoff and the newest engram of each model that ran the task. */
function pointsOf(suite: SuiteId): readonly Point[] {
  return MODEL_RUNS.flatMap((model) => {
    const arms = model.suites[suite];
    const base = arms?.scratch;
    if (!base) return [];
    return (["handoff", "engram"] as const).flatMap((arm) => {
      const cell = arms[arm];
      if (!cell) return [];
      const x = cell.tokens / base.tokens;
      return [{ model, arm, cell, x, y: cell.wallSeconds / base.wallSeconds }];
    });
  });
}

/** A log range that always holds 50% to 150%, with room around the outer points. */
function range(values: readonly number[]): Range {
  return [Math.min(0.45, Math.min(...values) / 1.15), Math.max(1.6, Math.max(...values) * 1.15)];
}

function scaleFor(points: readonly Point[], W: number, H: number): Scale {
  const xs = range(points.map((p) => p.x));
  const ys = range(points.map((p) => p.y));
  const place = (v: number, [lo, hi]: Range) => Math.log(v / lo) / Math.log(hi / lo);
  return {
    W,
    H,
    xs,
    ys,
    X: (v) => L + place(v, xs) * (W - L - R),
    Y: (v) => T + (1 - place(v, ys)) * (H - T - B),
  };
}

/** The ticks inside the range that stay at least `gap` pixels apart. */
function ticks(at: (v: number) => number, [lo, hi]: Range, gap: number): readonly number[] {
  return TICKS.reduce<number[]>((kept, v) => {
    if (v >= lo && v <= hi && kept.every((other) => Math.abs(at(v) - at(other)) >= gap))
      kept.push(v);
    return kept;
  }, []);
}

function drawAxes(svg: SVGSVGElement, s: Scale, suite: SuiteId): void {
  const bottom = s.H - B;
  const good = { class: "good", x: L, y: s.Y(1), width: s.X(1) - L, height: bottom - s.Y(1) };
  el("rect", good, svg);
  const line = (v: number) => (v === 1 ? "base" : "grid");
  for (const v of ticks(s.Y, s.ys, 22)) {
    el("line", { class: line(v), x1: L, x2: s.W - R, y1: s.Y(v), y2: s.Y(v) }, svg);
    label(svg, L - 6, s.Y(v) + 4, `${v * 100}%`, { "text-anchor": "end" });
  }
  for (const v of ticks(s.X, s.xs, 38)) {
    el("line", { class: line(v), x1: s.X(v), x2: s.X(v), y1: T, y2: bottom }, svg);
    label(svg, s.X(v), bottom + 16, `${v * 100}%`, { "text-anchor": "middle" });
  }
  label(svg, 0, 11, "wall time");
  const name = baseline(suite).arm.toLowerCase();
  label(svg, s.X(1), 11, name, { "text-anchor": "middle" });
  label(svg, s.W - R, s.H - 5, `prompt tokens, share of ${name}`, { "text-anchor": "end" });
}

/** A circle for the 1.6.0 round, a diamond for the round before; filled for engram. */
function mark(group: Element, p: Point, x: number, y: number, r: number): SVGElement {
  const style =
    p.arm === "handoff"
      ? "fill:var(--bg-deep);stroke:var(--soft);stroke-width:2"
      : "fill:var(--mark-us);stroke:var(--bg-deep);stroke-width:2";
  if (p.model.version === "1.6.0") return el("circle", { cx: x, cy: y, r: r - 1, style }, group);
  const d = `M${x},${y - r}L${x + r},${y}L${x},${y + r}L${x - r},${y}Z`;
  return el("path", { d, style }, group);
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

const dot = (x: number, y: number, r: number): Box => [x - r, y - r, x + r, y + r];

/** What a name should stay off: points and names first, then lines and the zone note. */
type Space = { readonly taken: Box[]; readonly lines: readonly Box[] };

/** The picked model's written handoff and engram, when it has both. */
function linkEnds(points: readonly Point[], picked: string): readonly [Point, Point] | undefined {
  const [from, to] = ["handoff", "engram"].map((arm) =>
    points.find((p) => p.model.key === picked && p.arm === arm),
  );
  return from && to ? [from, to] : undefined;
}

function spaceFor(points: readonly Point[], s: Scale, picked: string): Space {
  const bottom = s.H - B;
  const lines: Box[] = [
    [L, s.Y(1) - 1, s.W - R, s.Y(1) + 1],
    [s.X(1) - 1, T, s.X(1) + 1, bottom],
    [L + 8, bottom - 19, L + 8 + ZONE.length * 6, bottom - 5],
  ];
  const [from, to] = linkEnds(points, picked) ?? [];
  if (from && to) {
    const [x1, y1, x2, y2] = [s.X(from.x), s.Y(from.y), s.X(to.x), s.Y(to.y)];
    for (let t = 0.05; t < 1; t += 0.05) lines.push(dot(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 2));
  }
  return { taken: points.map((p) => dot(s.X(p.x), s.Y(p.y), 7)), lines };
}

/** Where a name may sit, best first: side (1 right, 0 centred, -1 left), then drop. All touch. */
const SPOTS = [
  [1, -8],
  [1, 15],
  [-1, -8],
  [-1, 15],
  [1, 4],
  [-1, 4],
  [0, 22],
  [0, -13],
] as const;

/**
 * Names an engram point in the first free spot. With none free, only the picked model is named,
 * in the least crowded spot; picking another point names it.
 */
function placeLabel(group: Element, p: Point, s: Scale, { taken, lines }: Space): void {
  const x = s.X(p.x);
  const y = s.Y(p.y);
  const words = p.model.version === "1.6.0" ? p.model.short : `${p.model.short} 1.5`;
  const wide = words.length * 6.4;
  type Spot = (typeof SPOTS)[number];
  const boxAt = ([side, dy]: Spot): Box => {
    const from = x + side * 11 + ((side - 1) * wide) / 2;
    return [from, y + dy - 11, from + wide, y + dy + 3];
  };
  /* Covering a point or a name costs more than crossing a line. */
  const crowd = (spot: Spot) => {
    const box = boxAt(spot);
    if (box[0] < L || box[2] > s.W || box[1] < T || box[3] > s.H - B)
      return Number.POSITIVE_INFINITY;
    const hits = (boxes: readonly Box[]) => boxes.filter((other) => overlaps(box, other)).length;
    return 100 * hits(taken) + Math.min(99, hits(lines));
  };
  const best = SPOTS.reduce<Spot>(
    (kept, spot) => (crowd(spot) < crowd(kept) ? spot : kept),
    SPOTS[0],
  );
  if (crowd(best) >= 100 && !group.classList.contains("on")) return;
  taken.push(boxAt(best));
  const [side, dy] = best;
  const anchor = side > 0 ? "start" : side < 0 ? "end" : "middle";
  label(group, x + side * 11, y + dy, words, { class: "lab", "text-anchor": anchor });
}

function bindTip(hit: SVGElement, p: Point, { suite, s, tip }: Draw, setup: string): void {
  const show = () => {
    const { tokens, wallSeconds, passed, runs } = p.cell;
    tip.innerHTML = `<b>${p.model.name}</b> · ${setup}<small>${formatNumber(tokens)} tokens, ${Math.round(p.x * 100)}% of ${baseline(suite).run}</small><small>${wallSeconds.toFixed(1)} s · ${passed}/${runs} passed</small>`;
    tip.hidden = false;
    const x = s.X(p.x);
    tip.style.left = `${clamp(x - tip.offsetWidth / 2, 0, Math.max(0, s.W - tip.offsetWidth))}px`;
    tip.style.top = `${s.Y(p.y) - tip.offsetHeight - 14}px`;
  };
  const hide = () => {
    tip.hidden = true;
  };
  hit.addEventListener("pointerenter", show);
  hit.addEventListener("focus", show);
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("blur", hide);
}

type Draw = {
  readonly suite: SuiteId;
  readonly s: Scale;
  readonly tip: HTMLElement;
  readonly picked: string;
  readonly pick: (key: string) => void;
};

/** The point and a larger hit area that shows the tip and picks the model. */
function drawPoint(svg: SVGSVGElement, p: Point, draw: Draw): SVGElement {
  const { suite, s, picked, pick } = draw;
  const x = s.X(p.x);
  const y = s.Y(p.y);
  const on = p.model.key === picked;
  const group = el("g", { class: on ? "on" : "off" }, svg);
  const shape = mark(group, p, x, y, on ? 9 : 7);
  shape.classList.add("pt");
  /* The handoff points land first, then engram moves in. */
  shape.style.setProperty("--delay", p.arm === "handoff" ? "0s" : "0.35s");
  const { tokens, wallSeconds, passed, runs } = p.cell;
  const setup = armName(p.arm, p.model.version, suite);
  const words = `${p.model.name}, ${setup}: ${formatNumber(tokens)} prompt tokens, ${wallSeconds.toFixed(1)} seconds, ${passed} of ${runs} passed`;
  const style = "fill:transparent;cursor:pointer";
  const attrs = { cx: x, cy: y, r: 13, tabindex: 0, role: "button", "aria-label": words, style };
  const hit = el("circle", { ...attrs, "data-point": `${p.model.key}:${p.arm}` }, group);
  bindTip(hit, p, draw, setup);
  bindPick(hit, () => pick(p.model.key));
  return group;
}

/** Picks on a click, Enter or Space, like any button. */
function bindPick(hit: SVGElement, pick: () => void): void {
  hit.addEventListener("click", pick);
  hit.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    pick();
  });
}

/** Swaps in a new drawing and puts the keyboard focus back on the same point. */
function replaceKeepingFocus(host: HTMLElement, ...nodes: Element[]): void {
  const focused = host.contains(document.activeElement)
    ? document.activeElement?.getAttribute("data-point")
    : undefined;
  host.replaceChildren(...nodes);
  if (focused)
    host.querySelector<SVGElement>(`[data-point="${focused}"]`)?.focus({ preventScroll: true });
}

/** A line from the picked model's written handoff to its engram. */
function drawLink(svg: SVGSVGElement, points: readonly Point[], picked: string, s: Scale): void {
  const [from, to] = linkEnds(points, picked) ?? [];
  if (!from || !to) return;
  const line = { class: "front", x1: s.X(from.x), y1: s.Y(from.y), x2: s.X(to.x), y2: s.Y(to.y) };
  el("line", line, svg);
}

function height(width: number): number {
  const beside = window.matchMedia("(min-width: 921px)").matches
    ? byId("tapes-panel").offsetHeight - 90
    : 0;
  return Math.round(beside ? clamp(beside, 320, 460) : clamp(width * 1.05, 320, 420));
}

/** Redraws the chart for the view at the host's width; clicking a point picks its model. */
export function drawScatter(view: View, pick: (key: string) => void, mode: Mode = "rest"): void {
  const host = byId("plot");
  const W = host.clientWidth;
  if (!W) return;
  const points = pointsOf(view.suite);
  const s = scaleFor(points, W, height(W));
  const against = baseline(view.suite).own;
  const svg = el("svg", {
    viewBox: `0 0 ${W} ${s.H}`,
    height: s.H,
    role: "group",
    "aria-label": `Prompt tokens and wall time of each model, as shares of its ${against}`,
  });
  if (mode !== "rest" && moving()) svg.classList.add(mode);
  drawAxes(svg, s, view.suite);
  drawLink(svg, points, view.model, s);
  /* After the grid and the link, so no line crosses the words. */
  label(svg, L + 8, s.H - B - 8, ZONE, { class: "zone" });
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  const space = spaceFor(points, s, view.model);
  const draw = { suite: view.suite, s, tip, picked: view.model, pick };
  /* The picked model is drawn last, so it sits on top. */
  const ordered = [...points].sort(
    (a, b) => Number(a.model.key === view.model) - Number(b.model.key === view.model),
  );
  const drawn = ordered.map((p) => [p, drawPoint(svg, p, draw)] as const);
  /* The picked model's name gets the first choice of spot. */
  for (const [p, group] of drawn.reverse()) if (p.arm === "engram") placeLabel(group, p, s, space);
  replaceKeepingFocus(host, svg, tip);
  byId("plot-title").textContent = `Every model against its ${against}`;
}
