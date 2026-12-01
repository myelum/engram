/** The benchmark section: task and model filters, the reading, the table and the release bars. */

import { byId } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import { RELEASE_READINGS, type ReleaseSuiteId } from "../lib/release-benchmark-data.ts";
import { type Mode, onFirstView } from "../motion.ts";
import {
  ARMS,
  EARLIER,
  EARLIER_ROWS,
  MODEL_IDS,
  MODELS,
  passingTokens,
  rowsFor,
  suiteInfo,
  type View,
} from "./data.ts";
import { drawScatter } from "./scatter.ts";
import { drawTapes } from "./tapes.ts";

const view: View = { suite: "resume", model: "both" };
let forgetViews: (() => void)[] = [];

function drawTable(): void {
  const coding = view.suite === "coding";
  const groups: View["model"][] = view.model === "both" ? ["both", ...MODEL_IDS] : [view.model];
  const body = groups.flatMap((model) =>
    rowsFor({ suite: view.suite, model }).map((row) => {
      const name = ARMS.find((a) => a.id === row.arm)?.name ?? row.arm;
      const who = model === "both" ? "Both models" : MODELS[model];
      const passing = coding
        ? `<td>${formatNumber(passingTokens(model, row.arm) ?? row.tokens)}</td>`
        : "";
      return `<tr><td>${name}<small>${who}</small></td><td>${formatNumber(row.tokens)}</td><td>${row.wallSeconds.toFixed(1)} s</td><td>${row.passed}/${row.runs}</td>${passing}</tr>`;
    }),
  );
  const extra = coding ? '<th scope="col">Tokens, passing runs</th>' : "";
  byId("points").innerHTML =
    `<thead><tr><th scope="col">Arm and model</th><th scope="col">Prompt tokens</th><th scope="col">Wall time</th><th scope="col">Passed</th>${extra}</tr></thead><tbody>${body.join("")}</tbody>`;
}

/** Draws the reading, tapes, scatter and table for the current filters. */
export function drawBench(mode: Mode = "rest"): void {
  byId("reading").textContent = RELEASE_READINGS[view.suite];
  byId("suite-note").textContent =
    `${suiteInfo(view.suite).caption} Medians include failed runs. A dashed ring marks an arm with failed runs. Each dashed line joins one model's best trade-offs.`;
  drawTapes(view, mode);
  drawScatter(view, mode);
  drawTable();
}

/** Plays the tapes and the scatter the first time each scrolls into view. */
export function playBenchOnView(): void {
  forgetViews = [
    onFirstView(byId("tapes"), {
      wait: () => drawTapes(view, "wait"),
      play: () => drawTapes(view, "play"),
      inset: "-18%",
    }),
    onFirstView(byId("plot"), {
      wait: () => drawScatter(view, "wait"),
      play: () => drawScatter(view, "play"),
      inset: "-18%",
    }),
  ];
}

/** Wires the task and model buttons; a click redraws and replays. */
export function bindFilters(): void {
  for (const group of document.querySelectorAll<HTMLElement>("[data-filter]")) {
    group.addEventListener("click", (event) => {
      const button = (event.target as Element).closest("button");
      const value = button?.dataset.value;
      if (!button || !value) return;
      if (group.dataset.filter === "suite") view.suite = value as ReleaseSuiteId;
      else view.model = value as View["model"];
      for (const other of group.querySelectorAll("button"))
        other.setAttribute("aria-pressed", String(other === button));
      for (const forget of forgetViews) forget();
      drawBench("play");
    });
  }
}

/** Builds the bars of the earlier setup, one panel per model. */
export function buildReleaseBars(): void {
  const max = Math.max(...EARLIER.flatMap((m) => m.tokens));
  byId("progress").innerHTML = EARLIER.map(({ model, note, tokens }) => {
    const rows = tokens.map((value, i) => {
      const row = EARLIER_ROWS[i] ?? EARLIER_ROWS[0];
      const width = ((value / max) * 100).toFixed(1);
      return `<li style="--i:${i}" class="${row.kind}"><span>${row.name}</span><div><i style="width:${width}%"></i></div><b>${(value / 1000).toFixed(1)}k</b></li>`;
    });
    return `<figure class="panel"><figcaption><h3>${model}</h3><span>${note}</span></figcaption><ul class="bars">${rows.join("")}</ul></figure>`;
  }).join("");
}
