/**
 * Release progression: per task, each engram release's median token change against the
 * task's baseline, as bars around zero. Left of zero read less. One round, so one harness.
 */

import { settle } from "../motion.ts";
import { label, monoWidth, svg, tipMark } from "./draw.ts";
import { suiteLabel } from "./labels.ts";
import { setStop } from "./rove.ts";
import { linearScale, linearTicks } from "./scale.ts";
import { pct, progression, totalOf } from "./stats.ts";
import type { SuiteId } from "./types.ts";

/** Find code first: it tells the story of the three releases best. */
export const RELEASE_ORDER: readonly SuiteId[] = ["discovery", "resume", "coding", "relay"];

const BAR = 16;
const ROW = 26;
const HEAD = 30;
const GAP = 18;

/** A bar from zero to `to`, square at zero and rounded 4 px at its data end. */
function barPath(zero: number, to: number, y: number): string {
  const r = Math.min(4, Math.abs(to - zero));
  const dir = Math.sign(to - zero) || 1;
  const end = to - dir * r;
  return [
    `M${zero},${y}`,
    `H${end}`,
    `Q${to},${y} ${to},${y + r}`,
    `V${y + BAR - r}`,
    `Q${to},${y + BAR} ${end},${y + BAR}`,
    `H${zero}Z`,
  ].join("");
}

/** Draws one task's group: its name, then a bar per release; returns the group's height. */
function drawGroup(
  root: SVGSVGElement,
  suite: SuiteId,
  top: number,
  x: (v: number) => number,
  ticks: readonly number[],
): number {
  const { steps } = progression([suite])[0] ?? { steps: [] };
  const g = svg("g", { class: "rv-group" }, root);
  // Grid lines run through the bars only, so the task names stay clear.
  const [y1, y2] = [top + HEAD - 6, top + HEAD + steps.length * ROW - 4];
  for (const tick of ticks) {
    const at = x(tick);
    svg("line", { class: tick === 0 ? "rv-zero" : "rs-grid", x1: at, x2: at, y1, y2 }, g);
  }
  const name = label(suiteLabel(suite), { class: "rv-task", x: 0, y: top + 18 }, g);
  const base = svg("tspan", { class: "rv-base", dx: 10 }, name);
  base.textContent = suite === "relay" ? "vs notes file" : "vs scratch";
  steps.forEach((step, i) => {
    const y = top + HEAD + i * ROW;
    const total = totalOf(suite, step.arm);
    const sign = step.change < 0 ? "less" : "more";
    const bar = svg(
      "g",
      {
        class: "rv-bar",
        "data-sign": sign,
        style: `--i:${i}`,
      },
      g,
    );
    tipMark(
      bar,
      `${pct(step.change)} tokens|${step.arm.replace("-", " ")} on ${suiteLabel(suite)}|${total.passed}/${total.runs} runs passed`,
    );
    label(step.arm.replace("engram-", ""), { class: "rv-rel", x: 0, y: y + 12 }, bar);
    svg("path", { d: barPath(x(0), x(step.change), y) }, bar);
    const end = x(step.change);
    const outside = step.change < 0 ? end - 6 : end + 6;
    label(
      pct(step.change),
      {
        class: "rv-val",
        x: outside,
        y: y + 12,
        "text-anchor": step.change < 0 ? "end" : "start",
      },
      bar,
    );
  });
  return HEAD + steps.length * ROW;
}

/** Draws the release bars at `width` into `frame`. */
export function drawReleases(frame: HTMLElement, width: number): void {
  settle(frame);
  const groups = progression(RELEASE_ORDER);
  const changes = groups.flatMap((g) => g.steps.map((s) => s.change));
  const left = width >= 560 ? 104 : 56;
  const pad = monoWidth(5, 12) + 10;
  const lo = Math.min(-50, ...changes);
  const hi = Math.max(50, ...changes);
  const x = linearScale(lo, hi, left + pad, width - pad);
  const rows = changes.length;
  const height = groups.length * (HEAD + GAP) + rows * ROW + 24;
  const root = svg("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: "group",
    "data-cols": 1,
  });
  root.setAttribute("aria-label", summary());
  const bottom = height - 24;
  const ticks = linearTicks(lo, hi, width >= 560 ? 6 : 3);
  for (const tick of ticks) {
    label(
      tick === 0 ? "0" : pct(tick),
      { class: "rs-tick", x: x(tick), y: bottom + 17, "text-anchor": "middle" },
      root,
    );
  }
  let top = 0;
  for (const { suite } of groups) top += drawGroup(root, suite, top, x, ticks) + GAP;
  const bars = (node: Element) => [...node.querySelectorAll<SVGElement>("[data-tip]")];
  const old = bars(frame);
  const held = old.indexOf(document.activeElement as SVGElement);
  const kept = old.findIndex((bar) => bar.getAttribute("tabindex") === "0");
  const next = bars(root);
  setStop(next, Math.max(0, held, kept));
  frame.querySelector("svg")?.remove();
  frame.prepend(root);
  // A redraw replaces the bars: give focus back to the one that had it.
  if (held >= 0) next[held]?.focus({ preventScroll: true });
}

/** The chart in one sentence per task, for screen readers. */
function summary(): string {
  return progression(RELEASE_ORDER)
    .map(
      ({ suite, steps }) =>
        `${suiteLabel(suite)}: ${steps.map((s) => `${s.arm.replace("engram-", "")} ${pct(s.change)}`).join(", ")}`,
    )
    .join(". ");
}
