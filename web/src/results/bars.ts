/**
 * The picked model's setups as one row each, once for tokens read and once for time taken.
 * Bars share a track and a line marks the baseline: a bar that stops short of the line beat it,
 * and the part that crosses it is drawn as a loss.
 */

import { byId } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import type { ModelRun, SuiteId } from "../lib/rounds.ts";
import { armName, baseline, limitOf, modelByKey, type View, whyMissing } from "./data.ts";
import { badge, passTone } from "./reading.ts";
import { barOf, type Measure, measureOf, type Row, ratioOf, reachOf, rowsOf } from "./shares.ts";

type Column = {
  readonly measure: Measure;
  readonly title: string;
  readonly show: (value: number) => string;
};

const COLUMNS: readonly Column[] = [
  { measure: "tokens", title: "Tokens read", show: (value) => formatNumber(Math.round(value)) },
  { measure: "time", title: "Time taken", show: (value) => `${value.toFixed(1)} s` },
];

const percent = (share: number) => `${(share * 100).toFixed(2)}%`;

/** One measure of one setup: the bar, its exact median and its change against the baseline. */
function cell(row: Row, column: Column, model: ModelRun, suite: SuiteId, reach: number): string {
  const base = model.suites[suite]?.scratch;
  if (!base) return "";
  const ratio = ratioOf(row.cell, base, column.measure);
  const bar = barOf(ratio, reach);
  const change = row.arm.id === "scratch" ? { text: "baseline", tone: "same" } : badge(ratio);
  const stopped =
    column.measure === "time" && row.cell.wallSeconds >= limitOf(suite, model.version)
      ? '<small class="limit">hit the time limit</small>'
      : "";
  const against = `<span class="vh"> vs ${baseline(suite).arm.toLowerCase()}</span>`;
  return `<div class="cell"><span class="cap">${column.title}</span><span class="track" aria-hidden="true"><span class="bar"><i class="fill" style="--end:${percent(bar.fill)}"></i><i class="over" style="--start:${percent(bar.line)};--end:${percent(bar.over)}"></i></span></span><b class="val">${column.show(measureOf(row.cell, column.measure))}</b><span class="badge" data-tone="${change.tone}">${change.text}${change.text === "baseline" ? "" : against}</span>${stopped}</div>`;
}

/** The setup's name and how many of its runs passed, against the baseline's. */
function who(row: Row, model: ModelRun, suite: SuiteId): string {
  const base = model.suites[suite]?.scratch;
  const tone = base && row.arm.id !== "scratch" ? passTone(row.cell, base) : "same";
  const versus = {
    better: " (more than the baseline)",
    worse: " (fewer than the baseline)",
    same: "",
  }[tone];
  const pass = `<span class="pill" data-tone="${tone}">${row.cell.passed}/${row.cell.runs} passed<span class="vh">${versus}</span></span>`;
  return `<div class="who"><span class="nm">${armName(row.arm.id, model.version, suite)}</span>${pass}</div>`;
}

/** The legend under the chart: what each setup was, in the words of the page. */
function legend(rows: readonly Row[], suite: SuiteId): string {
  const notes = suite === "relay";
  const says: Readonly<Record<string, string>> = {
    engram: "the agent gets engram's brief",
    previous: "the release before, same setup",
    handoff: notes
      ? "the first agent writes a handoff for the second"
      : "the agent gets a written note from the last session",
    scratch: notes
      ? "the first agent leaves a plain notes file"
      : "the agent starts with nothing and reads the code",
  };
  return rows
    .map(
      ({ arm }) =>
        `<li data-arm="${arm.id}"><b>${armNameShort(arm.id, suite)}</b> ${says[arm.id]}</li>`,
    )
    .join("");
}

const armNameShort = (arm: string, suite: SuiteId): string =>
  ({
    engram: "Engram",
    previous: "Earlier engram",
    handoff: "Written handoff",
    scratch: baseline(suite).arm,
  })[arm] ?? arm;

/** Draws the legend and the rows of the picked model, or says why it has none. */
export function drawBars(view: View): void {
  const model = modelByKey(view.model);
  const rows = rowsOf(model, view.suite);
  const base = model.suites[view.suite]?.scratch;
  const chart = byId("charts");
  if (!rows.length || !base) {
    chart.innerHTML = `<p class="none">${whyMissing(model, view.suite)}</p>`;
    byId("legend").innerHTML = "";
    return;
  }
  const reach = reachOf(rows, base);
  const line = `<span class="mark" aria-hidden="true"></span>${baseline(view.suite).arm} = 100%`;
  const head = COLUMNS.map(
    ({ title }) => `<div class="col"><b>${title}</b><span>${line}</span></div>`,
  ).join("");
  const body = rows
    .map((row, i) => {
      const cells = COLUMNS.map((column) => cell(row, column, model, view.suite, reach)).join("");
      const kind = row.arm.id === "engram" ? " us" : "";
      return `<li class="row${kind}" data-arm="${row.arm.id}" style="--i:${i};--ref:${percent(1 / reach)}">${who(row, model, view.suite)}${cells}</li>`;
    })
    .join("");
  chart.innerHTML = `<div class="head" aria-hidden="true"><span></span>${head}</div><ul class="rows">${body}</ul>`;
  byId("legend").innerHTML = legend(rows, view.suite);
}
