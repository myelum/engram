/** The benchmark section: task and model filters, the picked model's answers, charts and losses. */

import { byId, say } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import { TRAPS16 } from "../lib/round16-data.ts";
import { CURRENT, MODEL_RUNS, NO_TRAP_FOLLOWED, type SuiteId } from "../lib/rounds.ts";
import { morph, onFirstView } from "../motion.ts";
import { drawBars } from "./bars.ts";
import {
  ARMS,
  armName,
  EARLIER,
  EARLIER_ROWS,
  modelByKey,
  modelFor,
  SUITES,
  type View,
  whyMissing,
} from "./data.ts";
import { buildGlance, drawGlance } from "./glance.ts";
import { factsOf, handoffNote, losses, pickOf, takeaway, trapLosses } from "./reading.ts";
import { bindTabs, selectTab } from "./tabs.ts";

const view: View = { suite: "resume", model: "glm" };
let forgetView: () => void = () => {};
let shownAnswer = "";

function drawTable(): void {
  const body = MODEL_RUNS.flatMap((model) =>
    ARMS.flatMap(({ id }) => {
      const cell = model.suites[view.suite]?.[id];
      if (!cell) return [];
      // A model can appear in both rounds, so the earlier round's rows say so.
      const round = model.version === "1.5.0" ? " · 1.5.0 round" : "";
      const setup = `${armName(id, model.version, view.suite)}${round}`;
      return [
        `<tr><td>${model.name}<small>${setup}</small></td><td>${formatNumber(cell.tokens)}</td><td>${cell.wallSeconds.toFixed(1)} s</td><td>${cell.passed}/${cell.runs}</td></tr>`,
      ];
    }),
  );
  byId("points").innerHTML =
    `<thead><tr><th scope="col">Model and setup</th><th scope="col">Prompt tokens</th><th scope="col">Wall time</th><th scope="col">Passed</th></tr></thead><tbody>${body.join("")}</tbody>`;
}

/** The picked model's takeaway and three answers, announced only when they change. */
function drawAnswer(): void {
  const model = modelByKey(view.model);
  const found = factsOf(model, view.suite);
  const arms = model.suites[view.suite];
  const instead = view.suite === "relay" ? "a notes file" : "starting from scratch";
  say(
    byId("answer-title"),
    found
      ? `${model.name}: engram ${model.version} instead of ${instead}`
      : whyMissing(model, view.suite),
  );
  const pick = pickOf(model, view.suite);
  say(byId("takeaway"), pick ? takeaway(pick) : "");
  say(
    byId("aside"),
    pick ? handoffNote({ handoff: arms?.handoff, base: pick.base, suite: view.suite }) : "",
  );
  const html = (found ?? [])
    .map(
      ({ label, big, small, tone }) =>
        `<div data-tone="${tone}"><dt>${label}</dt><dd class="big">${big}</dd><dd class="note">${small}</dd></div>`,
    )
    .join("");
  if (html === shownAnswer) return;
  shownAnswer = html;
  byId("facts").innerHTML = html;
}

/** Points each tab panel at the tab that names it. */
function labelPanels(): void {
  byId("task-panel").setAttribute("aria-labelledby", `task-${view.suite}`);
  byId("model-panel").setAttribute("aria-labelledby", `model-${view.model}`);
}

/** Switches the verdict and the rows to another model. */
function pickModel(key: string): void {
  view.model = key;
  selectTab(modelList(), key);
  forgetView();
  byId("charts").dataset.motion = "";
  labelPanels();
  drawAnswer();
  drawBars(view);
}

/** Draws the overview, verdict, rows and table for the current filters. */
export function drawBench(): void {
  say(byId("task-says"), SUITES.find((suite) => suite.id === view.suite)?.says ?? "");
  drawGlance(view);
  labelPanels();
  drawAnswer();
  drawBars(view);
  drawTable();
}

/** Grows the bars the first time the chart scrolls into view. */
export function playBenchOnView(): void {
  const chart = byId("charts");
  forgetView = onFirstView(chart, {
    wait: () => {
      chart.dataset.motion = "wait";
    },
    play: () => {
      chart.dataset.motion = "go";
    },
    inset: "-18%",
  });
}

const modelList = () => document.querySelector("[data-filter='model']") as HTMLElement;
const suiteList = () => document.querySelector("[data-filter='suite']") as HTMLElement;

/** Moves on to another task, keeping the model when it ran that task. */
function pickSuite(id: string): void {
  view.suite = id as SuiteId;
  selectTab(suiteList(), id);
  view.model = modelFor(MODEL_RUNS, view.suite, view.model);
  selectTab(modelList(), view.model);
  forgetView();
  byId("charts").dataset.motion = "";
  drawBench();
}

/** Builds the model tabs and wires both rows of tabs; a click redraws. */
export function bindFilters(): void {
  buildGlance();
  selectTab(suiteList(), view.suite);
  selectTab(modelList(), view.model);
  // Only the model panel morphs: a scoped transition swallows clicks inside its scope, and the
  // task panel holds the model tabs.
  bindTabs(suiteList(), (id) => morph(byId("model-panel"), () => pickSuite(id)));
  bindTabs(modelList(), (key) => morph(byId("model-panel"), () => pickModel(key)));
}

/** Fills the list of places the current release did worse. */
export function buildNotes(): void {
  const trap =
    "Hand over: no setup followed the planted false note, so engram's check of notes made no difference there.";
  const lines = [
    ...losses(CURRENT),
    ...trapLosses(TRAPS16, CURRENT),
    ...(NO_TRAP_FOLLOWED ? [trap] : []),
  ];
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
