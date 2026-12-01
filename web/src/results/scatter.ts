/** Tokens against wall time: one point per arm and model, with each model's best trade-offs. */

import { byId, clamp } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import {
  type ReleaseModelId,
  type ReleaseModelResult,
  releaseModelResults,
} from "../lib/release-benchmark-data.ts";
import { type Mode, moving } from "../motion.ts";
import { ARMS, MODEL_IDS, MODELS, type View } from "./data.ts";

const L = 40;
const R = 6;
const T = 12;
const B = 38;

type Attrs = Readonly<Record<string, string | number>>;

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

type Scale = {
  readonly W: number;
  readonly H: number;
  readonly X: (tokens: number) => number;
  readonly Y: (seconds: number) => number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly step: number;
};

function niceStep(raw: number): number {
  const base = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * base).find((v) => v >= raw) ?? base * 10;
}

/** Scales cover every point of the suite, so switching the model does not move the axes. */
function scaleFor(all: readonly ReleaseModelResult[], W: number, H: number): Scale {
  const xs = all.map((p) => p.tokens);
  const ys = all.map((p) => p.wallSeconds);
  const x0 = Math.min(...xs) / 1.2;
  const x1 = Math.max(...xs) * 1.2;
  const step = niceStep((Math.max(...ys) - Math.min(...ys)) / 4);
  const y0 = Math.floor((Math.min(...ys) * 0.85) / step) * step;
  const y1 = Math.ceil((Math.max(...ys) * 1.05) / step) * step;
  return {
    W,
    H,
    x0,
    x1,
    y0,
    y1,
    step,
    X: (v) => L + (Math.log(v / x0) / Math.log(x1 / x0)) * (W - L - R),
    Y: (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B),
  };
}

function drawAxes(svg: SVGSVGElement, s: Scale): void {
  for (let v = s.y0; v <= s.y1; v += s.step) {
    el("line", { class: "grid", x1: L, x2: s.W - R, y1: s.Y(v), y2: s.Y(v) }, svg);
    label(svg, L - 6, s.Y(v) + 4, `${v} s`, { "text-anchor": "end" });
  }
  let drawn = Number.NEGATIVE_INFINITY;
  for (let e = 3; e < 7; e++) {
    for (const m of [1, 1.5, 2, 3, 5, 7]) {
      const v = m * 10 ** e;
      if (v < s.x0 || v > s.x1 || s.X(v) - drawn < 40) continue;
      drawn = s.X(v);
      el("line", { class: "grid", x1: drawn, x2: drawn, y1: T, y2: s.H - B }, svg);
      label(svg, drawn, s.H - B + 16, `${v / 1000}k`, { "text-anchor": "middle" });
    }
  }
  label(svg, s.W - R, s.H - 5, "median prompt tokens, log scale", { "text-anchor": "end" });
}

/** A staircase through the points no other point of that model beats on both axes. */
function drawFrontier(
  svg: SVGSVGElement,
  list: readonly ReleaseModelResult[],
  s: Scale,
  dash: string,
): void {
  let best = Number.POSITIVE_INFINITY;
  const front = [...list]
    .sort((a, b) => a.tokens - b.tokens)
    .filter((p) => {
      if (p.wallSeconds >= best) return false;
      best = p.wallSeconds;
      return true;
    });
  const first = front[0];
  if (!first) return;
  let d = `M${s.X(first.tokens)},${T}V${s.Y(first.wallSeconds)}`;
  for (const p of front.slice(1)) d += `H${s.X(p.tokens)}V${s.Y(p.wallSeconds)}`;
  const style = `fill:none;stroke:var(--muted);stroke-width:1.2;opacity:.8;stroke-dasharray:${dash}`;
  el("path", { class: "front", d: `${d}H${s.W - R}`, style }, svg);
}

function mark(group: Element, p: ReleaseModelResult, x: number, y: number): SVGElement {
  const color = ARMS.find((a) => a.id === p.arm)?.color ?? "--muted";
  const style =
    p.arm === "handoff"
      ? "fill:var(--bg-deep);stroke:var(--soft);stroke-width:2"
      : `fill:var(${color});stroke:var(--bg-deep);stroke-width:2`;
  if (p.model === "qwen")
    return el("rect", { x: x - 6, y: y - 6, width: 12, height: 12, rx: 1.5, style }, group);
  return el("circle", { cx: x, cy: y, r: 6.5, style }, group);
}

/** Labels the newest engram in the first of four spots that covers no other point. */
function labelEngram(
  group: Element,
  p: ReleaseModelResult,
  others: readonly (readonly [number, number])[],
  s: Scale,
): void {
  const x = s.X(p.tokens);
  const y = s.Y(p.wallSeconds);
  const words = `1.5.0 ${p.model === "qwen" ? "Qwen" : "DeepSeek"}`;
  const wide = words.length * 6.4;
  const spots = [
    [1, -9],
    [1, 15],
    [-1, -9],
    [-1, 15],
  ] as const;
  const spot = spots.find(([side, dy]) => {
    const from = side > 0 ? x + 12 : x - 12 - wide;
    const base = y + dy;
    return (
      from >= L &&
      from + wide <= s.W &&
      !others.some(
        ([ox, oy]) => ox > from - 8 && ox < from + wide + 8 && oy > base - 16 && oy < base + 9,
      )
    );
  });
  const [side, dy] = spot ?? spots[0];
  label(group, x + side * 12, y + dy, words, {
    class: "lab",
    "text-anchor": side > 0 ? "start" : "end",
  });
}

/** The point itself (with a ring when runs failed) and a larger hit area that shows the tip. */
function drawPoint(
  svg: SVGSVGElement,
  p: ReleaseModelResult,
  s: Scale,
  tip: HTMLElement,
): SVGElement {
  const x = s.X(p.tokens);
  const y = s.Y(p.wallSeconds);
  const group = el("g", {}, svg);
  const arm = ARMS.find((a) => a.id === p.arm)?.name ?? p.arm;
  const ringStyle = "fill:none;stroke:var(--warn);stroke-width:1.5;stroke-dasharray:3 2.5";
  const shapes: SVGElement[] =
    p.passed < p.runs ? [el("circle", { cx: x, cy: y, r: 11, style: ringStyle }, group)] : [];
  shapes.push(mark(group, p, x, y));
  /* Points arrive from the longest way to the newest engram. */
  const delay = `${(ARMS.length - 1 - ARMS.findIndex((a) => a.id === p.arm)) * 0.25}s`;
  for (const shape of shapes) {
    shape.classList.add("pt");
    shape.style.setProperty("--delay", delay);
  }
  const words = `${arm}, ${MODELS[p.model]}: ${formatNumber(p.tokens)} prompt tokens, ${p.wallSeconds.toFixed(1)} seconds, ${p.passed} of ${p.runs} passed`;
  const hit = el(
    "circle",
    {
      cx: x,
      cy: y,
      r: 14,
      tabindex: 0,
      role: "img",
      "aria-label": words,
      style: "fill:transparent",
    },
    group,
  );
  const show = () => {
    tip.innerHTML = `<b>${arm}</b> · ${MODELS[p.model]}<small>${formatNumber(p.tokens)} tokens · ${p.wallSeconds.toFixed(1)} s · ${p.passed}/${p.runs} passed</small>`;
    tip.hidden = false;
    tip.style.left = `${clamp(x - tip.offsetWidth / 2, 0, Math.max(0, s.W - tip.offsetWidth))}px`;
    tip.style.top = `${y - tip.offsetHeight - 14}px`;
  };
  const hide = () => {
    tip.hidden = true;
  };
  hit.addEventListener("pointerenter", show);
  hit.addEventListener("focus", show);
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("blur", hide);
  return group;
}

function height(width: number): number {
  const beside = window.matchMedia("(min-width: 921px)").matches ? byId("tapes").offsetHeight : 0;
  return Math.round(beside ? clamp(beside, 280, 460) : clamp(width * 0.68, 280, 370));
}

const DASH: Readonly<Record<ReleaseModelId, string>> = { deepseek: "6 4", qwen: "2 3" };

/** Redraws the scatter for the view at the host's width. */
export function drawScatter(view: View, mode: Mode = "rest"): void {
  const host = byId("plot");
  const W = host.clientWidth;
  if (!W) return;
  const all = releaseModelResults(view.suite);
  const shown = all.filter((p) => view.model === "both" || p.model === view.model);
  const s = scaleFor(all, W, height(W));
  const aria = "Median prompt tokens against median wall time, one point per arm and model";
  const svg = el("svg", {
    viewBox: `0 0 ${W} ${s.H}`,
    height: s.H,
    role: "group",
    "aria-label": aria,
  });
  if (mode !== "rest" && moving()) svg.classList.add(mode);
  drawAxes(svg, s);
  for (const model of MODEL_IDS) {
    const list = shown.filter((p) => p.model === model);
    if (list.length) drawFrontier(svg, list, s, DASH[model]);
  }
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  for (const p of shown) {
    const group = drawPoint(svg, p, s, tip);
    if (p.arm !== "engram") continue;
    const others = shown
      .filter((q) => q !== p)
      .map((q) => [s.X(q.tokens), s.Y(q.wallSeconds)] as const);
    labelEngram(group, p, others, s);
  }
  host.replaceChildren(svg, tip);
}
