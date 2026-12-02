/** Wires the results and field sections: headline tiles, the three charts, their tables, field. */

import { byId } from "../dom.ts";
import { onFirstView } from "../motion.ts";
import { bindTips, el, onWidth } from "./draw.ts";
import { buildCoverage, buildLeases, claimed, snapshotLine } from "./field.ts";
import { buildHeat, buildHeatKey } from "./heat.ts";
import { MODELS, SUITES } from "./labels.ts";
import { drawReleases } from "./release.ts";
import { gapsLine, lossLine, type Pick, pct, type Tile, tileOf } from "./stats.ts";
import { arriveOnce, bindStrip, drawStrip, pickModel, type Strip } from "./strip.ts";
import { heatTable, releaseTable, stripTable } from "./table.ts";
import { bindTabs, selectTab } from "./tabs.ts";
import type { SuiteId } from "./types.ts";

/** Headline tiles in shape order: circle, square, triangle. */
const TILES: readonly (readonly [SuiteId, string])[] = [
  ["discovery", "c"],
  ["resume", "s"],
  ["coding", "t"],
];

function tileNode(tile: Tile, shape: string): HTMLElement {
  const box = el("div", "rs-tile");
  box.dataset.shape = shape;
  const name = SUITES.find((s) => s.id === tile.suite)?.label ?? tile.suite;
  const pass = el("p", "rs-passes");
  pass.append(el("b", "", `${tile.passed}/${tile.runs}`), " passed");
  if (tile.versus) pass.append(` · ${tile.versus.name} ${tile.versus.passed}/${tile.runs}`);
  box.append(
    el("p", "rs-task", name),
    el("p", "rs-num", pct(tile.change)),
    el("p", "rs-what", "prompt tokens"),
    pass,
    el(
      "p",
      "rs-basis",
      `engram 1.6.0 vs from scratch · median of ${tile.models} models · ${tile.runs} runs`,
    ),
  );
  return box;
}

/** Toggles every chart's table view: the button says which view is showing. */
function bindTableToggles(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>(".rs-view")) {
    button.addEventListener("click", () => {
      const figure = button.closest("figure");
      const on = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(on));
      button.textContent = on ? "Chart" : "Table";
      for (const part of figure?.querySelectorAll<HTMLElement>("[data-view]") ?? [])
        part.hidden = (part.dataset.view === "table") !== on;
    });
  }
}

/** The strip plot with its task tabs, model menu and table. */
function initStrip(): void {
  const frame = byId("strip-plot");
  const tabs = byId("strip-tasks");
  const menu = byId<HTMLSelectElement>("strip-model");
  const tableBox = byId("strip-table");
  const strip: Strip = {
    suite: "resume",
    pick: "all",
    dots: [],
    active: undefined,
    frame,
    tip: byId("strip-tip"),
    say: byId("strip-say"),
    note: byId("strip-note"),
  };
  menu.append(...MODELS.map((m) => new Option(m.name, m.id)));
  const show = (suite: string) => {
    strip.suite = suite as SuiteId;
    selectTab(tabs, suite);
    byId("strip-panel").setAttribute("aria-labelledby", `task-${suite}`);
    frame.setAttribute(
      "aria-label",
      `Every run of ${SUITES.find((s) => s.id === suite)?.label}. Arrow keys step through the runs.`,
    );
    drawStrip(strip, frame.clientWidth);
    tableBox.replaceChildren(stripTable(strip.suite));
  };
  bindTabs(tabs, show);
  menu.addEventListener("change", () => pickModel(strip, menu.value as Pick));
  bindStrip(strip);
  show("resume");
  onWidth(frame, (width) => drawStrip(strip, width));
  arriveOnce(frame);
}

/** Grows the release bars from zero once, the first time they are seen. */
function playReleases(frame: HTMLElement): void {
  onFirstView(frame, {
    wait: () => {
      frame.dataset.motion = "wait";
    },
    play: () => {
      frame.dataset.motion = "go";
    },
  });
}

/** Builds both sections. */
export function initResults(): void {
  byId("rs-tiles").replaceChildren(
    ...TILES.map(([suite, shape]) => tileNode(tileOf(suite), shape)),
  );
  initStrip();
  const release = byId("release-plot");
  onWidth(release, (width) => drawReleases(release, width));
  byId("release-table").replaceChildren(releaseTable());
  bindTips(release.closest("figure") ?? release);
  playReleases(release);
  const heat = byId("heat-grid");
  buildHeat(heat);
  buildHeatKey(byId("heat-key"));
  bindTips(heat.closest("figure") ?? heat);
  byId("heat-table").replaceChildren(heatTable());
  byId("loss-line").textContent = lossLine(3);
  byId("method-gaps").textContent = gapsLine();
  bindTableToggles();
  buildCoverage(byId("fd-cover"));
  buildLeases(byId("fd-bar"), byId("fd-key"));
  byId("fd-claimed").textContent = String(claimed());
  byId("fd-stamp").textContent = snapshotLine();
}
