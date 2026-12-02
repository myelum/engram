/**
 * Where engram 1.6.0 wins and loses: a model × task grid. Cool cells read fewer tokens than
 * the model's own baseline, warm cells more; each cell prints its change and its passes.
 */

import { el, tipMark } from "./draw.ts";
import { MODELS, SUITES } from "./labels.ts";
import { setStop } from "./rove.ts";
import { binOf } from "./scale.ts";
import { compact, type HeatCell, heatOf, pct } from "./stats.ts";

/** One cell: change, passes against the baseline's, and a significance mark when it has one. */
function cellOf(cell: HeatCell | undefined, model: string, task: string): HTMLElement {
  const box = el("div", "hm-cell");
  box.setAttribute("role", "gridcell");
  if (!cell) {
    box.dataset.bin = "none";
    box.append(el("span", "hm-pct", "–"));
    tipMark(box, `no runs|${model} · ${task}`);
    return box;
  }
  box.dataset.bin = cell.lowN ? "low" : String(binOf(cell.vsScratch));
  box.append(el("span", "hm-pct", pct(cell.vsScratch)));
  const passes = el(
    "span",
    "hm-pass",
    `${cell.passed}/${cell.runs} vs ${cell.basePassed}/${cell.runs}`,
  );
  box.append(passes);
  if (cell.lowN) box.append(el("span", "hm-flag", `n=${cell.runs}`));
  else if (cell.p !== null && cell.p < 0.05) box.append(el("span", "hm-flag", "p<.05"));
  tipMark(
    box,
    [
      `${pct(cell.vsScratch)} tokens`,
      `${model} · ${task}`,
      `median ${compact(cell.tokens)} vs ${compact(cell.baseTokens)}`,
      `passed ${cell.passed}/${cell.runs}, baseline ${cell.basePassed}/${cell.runs}`,
    ].join("|"),
  );
  return box;
}

/** Builds the grid into `frame`: a header row of tasks, then one row per model. */
export function buildHeat(frame: HTMLElement): void {
  const grid = el("div", "hm");
  grid.setAttribute("role", "grid");
  grid.dataset.cols = String(SUITES.length);
  grid.setAttribute("aria-label", "engram 1.6.0 against each model's baseline, by model and task");
  const head = el("div", "hm-row hm-head");
  head.setAttribute("role", "row");
  const corner = el("span", "hm-corner", "Model");
  corner.setAttribute("role", "columnheader");
  head.append(corner);
  for (const suite of SUITES) {
    const th = el("span", "hm-task", suite.label);
    th.setAttribute("role", "columnheader");
    th.append(el("small", "", suite.id === "relay" ? "vs notes file" : "vs scratch"));
    head.append(th);
  }
  grid.append(head);
  for (const model of MODELS) {
    const row = el("div", "hm-row");
    row.setAttribute("role", "row");
    const name = el("span", "hm-model", model.short);
    name.setAttribute("role", "rowheader");
    row.append(name);
    for (const suite of SUITES)
      row.append(cellOf(heatOf(model.id, suite.id), model.name, suite.label));
    grid.append(row);
  }
  frame.replaceChildren(grid);
  setStop([...grid.querySelectorAll<HTMLElement>("[data-tip]")], 0);
}

/** The diverging key: seven steps from much fewer to much more tokens. */
export function buildHeatKey(key: HTMLElement): void {
  const steps = el("span", "hm-steps");
  steps.setAttribute("aria-hidden", "true");
  for (const bin of [-3, -2, -1, 0, 1, 2, 3]) {
    const swatch = el("i", "");
    swatch.dataset.bin = String(bin);
    steps.append(swatch);
  }
  key.replaceChildren(
    el("span", "", "fewer tokens"),
    steps,
    el("span", "", "more tokens"),
    el("span", "hm-keylow", "n=1: too few runs"),
  );
}
