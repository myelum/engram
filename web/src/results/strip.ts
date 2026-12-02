/**
 * The "every run" strip plot: one row per setup, one dot per run on a shared log axis, a hollow
 * dot for a failed run, and the median as a labelled tick. Hover, or arrow keys, read a run.
 */

import { onFirstView } from "../motion.ts";
import { fillTip, label, monoWidth, placeTip, svg, type Tip } from "./draw.ts";
import { armName, modelName, NEWEST, suiteLabel } from "./labels.ts";
import { arrivalDelay, jitter, logScale, logTicks, placeLabel } from "./scale.ts";
import { compact, domainOf, type Pick, rowsOf } from "./stats.ts";
import type { Run, SuiteId } from "./types.ts";

/** Where things sit: wide screens keep names in a left column, narrow ones above each row. */
type Layout = {
  readonly wide: boolean;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly rowH: number;
  readonly dotY: number;
};

/** A drawn run, with its row and position for hit-testing and the keyboard. */
type Dot = { readonly x: number; readonly y: number; readonly row: number; readonly run: Run };

/** The plot's parts and the reader's current view. */
export type Strip = {
  suite: SuiteId;
  pick: Pick;
  dots: Dot[];
  active: Dot | undefined;
  readonly frame: HTMLElement;
  readonly tip: HTMLElement;
  readonly say: HTMLElement;
  readonly note: HTMLElement;
};

const DOT_R = 4.5;
const SPREAD_MS = 380;

function layoutOf(width: number): Layout {
  return width >= 560
    ? { wide: true, left: 150, right: width - 72, top: 24, rowH: 58, dotY: 32 }
    : { wide: false, left: 10, right: width - 10, top: 0, rowH: 80, dotY: 40 };
}

/** Draws the ticks and their hairlines; fewer ticks on a narrow screen. */
function drawAxis(
  root: SVGSVGElement,
  layout: Layout,
  bottom: number,
  x: (v: number) => number,
  domain: [number, number],
): void {
  const ticks = logTicks(domain[0], domain[1], layout.wide ? 8 : 4);
  for (const tick of ticks) {
    const at = x(tick);
    svg("line", { class: "rs-grid", x1: at, x2: at, y1: layout.top, y2: bottom }, root);
    label(
      compact(tick),
      { class: "rs-tick", x: at, y: bottom + 18, "text-anchor": "middle" },
      root,
    );
  }
  if (layout.wide) {
    label(
      "passed",
      { class: "rs-colhead", x: layout.right + 68, y: 12, "text-anchor": "end" },
      root,
    );
  }
}

/** Draws a row's name, baseline, dots and median group; returns its dots. */
function drawRow(
  root: SVGSVGElement,
  strip: Strip,
  index: number,
  layout: Layout,
  x: (v: number) => number,
): Dot[] {
  const row = rowsOf(strip.suite, "all")[index];
  if (!row) return [];
  const top = layout.top + index * layout.rowH;
  const cy = top + layout.dotY;
  const g = svg(
    "g",
    { class: `rs-row${row.arm === NEWEST ? " rs-us" : ""}`, "data-arm": row.arm },
    root,
  );
  svg("line", { class: "rs-base", x1: layout.left, x2: layout.right, y1: cy, y2: cy }, g);
  const nameY = layout.wide ? cy + 4 : top + 16;
  const nameX = layout.wide ? 0 : layout.left;
  svg("circle", { class: "rs-sw", cx: nameX + 5, cy: nameY - 4, r: 5 }, g);
  label(row.name, { class: "rs-name", x: nameX + 16, y: nameY }, g);
  const passX = layout.wide ? layout.right + 68 : layout.right;
  label("", { class: "rs-pass", x: passX, y: nameY, "text-anchor": "end" }, g);
  const dots = row.runs.map((run, j): Dot => {
    const at = {
      x: x(run[3]),
      y: cy + jitter(`${strip.suite}|${row.arm}|${run[0]}|${j}|${run[3]}`, 9),
    };
    const failed = run[5] !== 1;
    svg(
      "circle",
      {
        class: failed ? "rs-dot rs-miss" : "rs-dot",
        cx: at.x.toFixed(1),
        cy: at.y.toFixed(1),
        r: failed ? DOT_R - 1 : DOT_R,
        "data-model": run[0],
        style: `--d:${arrivalDelay(at.x, layout.left, layout.right - layout.left, SPREAD_MS)}ms`,
      },
      g,
    );
    return { ...at, row: index, run };
  });
  const med = svg("g", { class: "rs-med" }, g);
  svg("line", { x1: 0, x2: 0, y1: cy - 15, y2: cy + 15 }, med);
  label("", { y: layout.wide ? cy - 19 : cy + 31 }, med);
  return dots;
}

/** Draws the whole plot at `width` for the current task, then applies the model pick. */
export function drawStrip(strip: Strip, width: number): void {
  const layout = layoutOf(width);
  const rows = rowsOf(strip.suite, "all");
  const domain = domainOf(strip.suite);
  const x = logScale(domain[0] / 1.12, domain[1] * 1.12, layout.left, layout.right);
  const bottom = layout.top + rows.length * layout.rowH - (layout.wide ? 10 : 6);
  const height = bottom + 28;
  const root = svg("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    "aria-hidden": "true",
  });
  drawAxis(root, layout, bottom, x, domain);
  strip.dots = rows.flatMap((_, i) => drawRow(root, strip, i, layout, x));
  strip.frame.querySelector("svg")?.remove();
  strip.frame.prepend(root);
  strip.frame.dataset.wide = String(layout.wide);
  strip.active = undefined;
  strip.tip.hidden = true;
  pickModel(strip, strip.pick, x, layout);
}

/** Dims other models' runs and moves each median tick to the picked model's median. */
export function pickModel(
  strip: Strip,
  pick: Pick,
  x = scaleOf(strip),
  layout = layoutOf(strip.frame.clientWidth),
): void {
  strip.pick = pick;
  const root = strip.frame.querySelector("svg");
  if (!root) return;
  for (const dot of root.querySelectorAll<SVGCircleElement>(".rs-dot"))
    dot.classList.toggle("rs-dim", pick !== "all" && dot.dataset.model !== pick);
  const groups = root.querySelectorAll<SVGGElement>(".rs-row");
  rowsOf(strip.suite, pick).forEach((row, i) => {
    const g = groups[i];
    const pass = g?.querySelector(".rs-pass");
    if (pass)
      pass.textContent = row.picked.length
        ? `${row.passed}/${row.picked.length}${layout.wide ? "" : " passed"}`
        : "–";
    const med = g?.querySelector<SVGGElement>(".rs-med");
    const text = med?.querySelector("text");
    if (!med || !text) return;
    med.style.visibility = row.picked.length ? "" : "hidden";
    if (!row.picked.length) return;
    const at = x(row.median);
    const words = compact(row.median);
    const width = monoWidth(words.length, 12);
    med.style.transform = `translate(${at.toFixed(1)}px, 0)`;
    text.textContent = words;
    text.setAttribute("x", (placeLabel(at, width, layout.left, layout.right) - at).toFixed(1));
  });
  const empty = pick !== "all" && strip.dots.every((dot) => dot.run[0] !== pick);
  strip.note.hidden = !empty;
  if (empty)
    strip.note.textContent = `${modelName(pick)} ran one matched ${suiteLabel(strip.suite).toLowerCase()} per setup, too few to chart. The table lists it.`;
  if (strip.active && pick !== "all" && strip.active.run[0] !== pick) hide(strip);
}

/** The x scale of the plot as drawn now. */
function scaleOf(strip: Strip) {
  const layout = layoutOf(strip.frame.clientWidth);
  const domain = domainOf(strip.suite);
  return logScale(domain[0] / 1.12, domain[1] * 1.12, layout.left, layout.right);
}

const visible = (strip: Strip): Dot[] =>
  strip.dots.filter((dot) => strip.pick === "all" || dot.run[0] === strip.pick);

/** The tooltip of a run: tokens first, then who, how long and how it ended. */
function tipOf(run: Run): Tip {
  const [model, suite, arm, tokens, wall, outcome] = run;
  const ended = outcome === 1 ? "passed" : outcome === -1 ? "failed at the time limit" : "failed";
  return {
    lead: `${tokens.toLocaleString("en-US")} tokens`,
    lines: [`${modelName(model)} · ${armName(arm, suite)}`, `${wall.toFixed(1)} s · ${ended}`],
  };
}

/** Rings a run and shows its tooltip; `announce` also reads it out for the keyboard. */
function show(strip: Strip, dot: Dot, announce: boolean): void {
  strip.active = dot;
  const root = strip.frame.querySelector("svg");
  root?.querySelector(".rs-hi")?.remove();
  if (root) svg("circle", { class: "rs-hi", cx: dot.x, cy: dot.y, r: 9 }, root);
  const tip = tipOf(dot.run);
  fillTip(strip.tip, tip);
  placeTip(strip.tip, strip.frame, dot.x, dot.y - 12);
  if (announce) strip.say.textContent = [tip.lead, ...tip.lines].join(", ");
}

function hide(strip: Strip): void {
  strip.active = undefined;
  strip.tip.hidden = true;
  strip.frame.querySelector(".rs-hi")?.remove();
}

/** The run nearest the pointer, within 24 px. */
function nearest(strip: Strip, px: number, py: number): Dot | undefined {
  let best: Dot | undefined;
  let bestD = 24;
  for (const dot of visible(strip)) {
    const d = Math.hypot(dot.x - px, dot.y - py);
    if (d < bestD) [best, bestD] = [dot, d];
  }
  return best;
}

/** The run an arrow key moves to: along the row by size, or to the closest run of the next row. */
function step(strip: Strip, from: Dot, key: string): Dot | undefined {
  const dots = visible(strip);
  const row = dots.filter((d) => d.row === from.row).sort((a, b) => a.x - b.x);
  const at = row.indexOf(from);
  if (key === "ArrowRight") return row[at + 1];
  if (key === "ArrowLeft") return row[at - 1];
  if (key === "Home") return row[0];
  if (key === "End") return row.at(-1);
  const rows = [...new Set(dots.map((d) => d.row))].sort((a, b) => a - b);
  const next = rows[rows.indexOf(from.row) + (key === "ArrowDown" ? 1 : -1)];
  const target = dots.filter((d) => d.row === next);
  return target.sort((a, b) => Math.abs(a.x - from.x) - Math.abs(b.x - from.x))[0];
}

/** The first run the keyboard lands on: the newest release's run closest to its median. */
function firstDot(strip: Strip): Dot | undefined {
  const dots = visible(strip);
  const last = Math.max(...dots.map((d) => d.row));
  return dots.filter((d) => d.row === last).sort((a, b) => a.run[3] - b.run[3])[
    Math.floor(dots.filter((d) => d.row === last).length / 2)
  ];
}

/** Wires pointer and keyboard reading of runs. */
export function bindStrip(strip: Strip): void {
  const { frame } = strip;
  frame.addEventListener("pointermove", (event) => {
    const box = frame.getBoundingClientRect();
    const dot = nearest(strip, event.clientX - box.left, event.clientY - box.top);
    if (dot) show(strip, dot, false);
    else hide(strip);
  });
  frame.addEventListener("pointerleave", () => hide(strip));
  frame.addEventListener("blur", () => hide(strip));
  frame.addEventListener("focus", () => {
    const dot = strip.active ?? firstDot(strip);
    if (dot) show(strip, dot, true);
  });
  frame.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return hide(strip);
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const from = strip.active ?? firstDot(strip);
    const dot = from && (step(strip, from, event.key) ?? from);
    if (dot) show(strip, dot, true);
  });
}

/** Lets the runs fall into place, left to right, the first time the plot is seen. */
export function arriveOnce(frame: HTMLElement): void {
  onFirstView(frame, {
    wait: () => {
      frame.dataset.motion = "wait";
    },
    play: () => {
      frame.dataset.motion = "go";
      window.setTimeout(() => {
        frame.dataset.motion = "done";
      }, 1400);
    },
    inset: "-20%",
  });
}
