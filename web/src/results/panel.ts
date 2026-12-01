/** The benchmark section: task and model filters, the takeaway, the table and the losses. */

import { byId, say } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import {
  CURRENT,
  MODEL_RUNS,
  NO_TRAP_FOLLOWED,
  RUNS16_DONE,
  RUNS16_PLANNED,
  type SuiteId,
} from "../lib/rounds.ts";
import { type Mode, onFirstView } from "../motion.ts";
import {
  ARMS,
  armName,
  baseline,
  EARLIER,
  EARLIER_ROWS,
  modelFor,
  SUITES,
  type View,
} from "./data.ts";
import { losses, reading } from "./reading.ts";
import { drawScatter } from "./scatter.ts";
import { drawTapes } from "./tapes.ts";

const view: View = { suite: "resume", model: "glm" };
let forgetViews: (() => void)[] = [];

function drawTable(): void {
  const body = MODEL_RUNS.flatMap((model) =>
    ARMS.flatMap(({ id }) => {
      const cell = model.suites[view.suite]?.[id];
      if (!cell) return [];
      const setup = armName(id, model.version, view.suite);
      return [
        `<tr><td>${model.name}<small>${setup}</small></td><td>${formatNumber(cell.tokens)}</td><td>${cell.wallSeconds.toFixed(1)} s</td><td>${cell.passed}/${cell.runs}</td></tr>`,
      ];
    }),
  );
  byId("points").innerHTML =
    `<thead><tr><th scope="col">Model and setup</th><th scope="col">Prompt tokens</th><th scope="col">Wall time</th><th scope="col">Passed</th></tr></thead><tbody>${body.join("")}</tbody>`;
}

/** Marks the button of `value` as pressed in a filter group. */
function press(filter: "suite" | "model", value: string): void {
  for (const button of document.querySelectorAll(`[data-filter="${filter}"] button`))
    button.setAttribute("aria-pressed", String((button as HTMLElement).dataset.value === value));
}

/** Shows another model's squares and moves the chart's highlight to it. */
function pickModel(key: string): void {
  view.model = key;
  press("model", key);
  for (const forget of forgetViews) forget();
  drawTapes(view, "play");
  drawScatter(view, pickModel);
}

/** Names the grey square for the task; the hand-over has no earlier engram to show. */
function drawLegend(): void {
  byId("legend-base").textContent = baseline(view.suite).arm;
  byId("legend-prev").hidden = view.suite === "relay";
}

/** Draws the takeaway, the squares, the chart and the table for the current filters. */
export function drawBench(mode: Mode = "rest"): void {
  const { lead, detail } = reading(view.suite, CURRENT);
  say(byId("reading"), lead);
  say(byId("reading-more"), detail);
  const caption = SUITES.find((suite) => suite.id === view.suite)?.caption ?? "";
  byId("suite-note").textContent =
    `${caption} Medians include failed runs. Each model is compared only with its own runs.`;
  drawLegend();
  drawTapes(view, mode);
  drawScatter(view, pickModel, mode);
  drawTable();
}

/** Plays the squares and the chart the first time each scrolls into view. */
export function playBenchOnView(): void {
  forgetViews = [
    onFirstView(byId("tapes"), {
      wait: () => drawTapes(view, "wait"),
      play: () => drawTapes(view, "play"),
      inset: "-18%",
    }),
    onFirstView(byId("plot"), {
      wait: () => drawScatter(view, pickModel, "wait"),
      play: () => drawScatter(view, pickModel, "play"),
      inset: "-18%",
    }),
  ];
}

function modelButtons(): void {
  const group = document.querySelector('[data-filter="model"]');
  if (!group) return;
  group.innerHTML = MODEL_RUNS.map((model) => {
    const round = model.version === "1.5.0" ? " <small>1.5</small>" : "";
    return `<button type="button" data-value="${model.key}">${model.short}${round}</button>`;
  }).join("");
  press("model", view.model);
}

/** Moves on from a model that has not run engram on the task. */
function keepModelWithData(): void {
  view.model = modelFor(MODEL_RUNS, view.suite, view.model);
  press("model", view.model);
}

/** Builds the model buttons and wires both filters; a click redraws and replays. */
export function bindFilters(): void {
  modelButtons();
  for (const group of document.querySelectorAll<HTMLElement>("[data-filter]")) {
    group.addEventListener("click", (event) => {
      const value = (event.target as Element).closest("button")?.dataset.value;
      if (!value) return;
      if (group.dataset.filter === "model") return pickModel(value);
      view.suite = value as SuiteId;
      press("suite", value);
      keepModelWithData();
      for (const forget of forgetViews) forget();
      drawBench("play");
    });
  }
}

/** Fills the "still running" note and the list of places the current release did worse. */
export function buildNotes(): void {
  const partial = byId("partial");
  partial.hidden = RUNS16_DONE >= RUNS16_PLANNED;
  partial.textContent = `The 1.6.0 round is still running: ${RUNS16_DONE} of ${RUNS16_PLANNED} runs so far, so these numbers will move.`;
  const trap =
    "Hand over: no setup followed the planted false note, so engram's check of notes made no difference there.";
  const lines = [...losses(CURRENT), ...(NO_TRAP_FOLLOWED ? [trap] : [])];
  byId("losses").insertAdjacentHTML("afterbegin", lines.map((line) => `<li>${line}</li>`).join(""));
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
