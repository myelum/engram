/** One model's prompt tokens as squares: twenty squares are what a fresh start reads. */

import { byId, clamp, cssVar, fit, say } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import { type Cell, type ModelRun, PLANNED16, type SuiteId } from "../lib/rounds.ts";
import { type Mode, moving, tween } from "../motion.ts";
import { ARMS, type Arm, armName, baseline, modelByKey, type View } from "./data.ts";
import { verdict } from "./reading.ts";

const PER_ROW = 20;
let stop = () => {};

type Row = { readonly arm: Arm; readonly cell: Cell; readonly squares: number };

type Tape = {
  readonly ctx: CanvasRenderingContext2D;
  readonly size: number;
  readonly row: Row;
  readonly shown: Element;
};

/** The setups of one task, each counted in twentieths of the fresh start; 1.4.0 stays in the table. */
function rowsOf(model: ModelRun, suite: SuiteId): readonly Row[] {
  const arms = model.suites[suite];
  const base = arms?.scratch?.tokens;
  if (!base || !arms.engram) return [];
  return ARMS.flatMap((arm) => {
    const cell = arms[arm.id];
    if (!cell || arm.id === "older") return [];
    return [{ arm, cell, squares: Math.max(1, Math.round((cell.tokens / base) * PER_ROW)) }];
  });
}

function markup(model: ModelRun, suite: SuiteId, rows: readonly Row[]): string {
  return rows
    .map(({ arm, cell }) => {
      const going = model.version === "1.6.0" && cell.runs < PLANNED16[suite] ? " so far" : "";
      const small = `${cell.passed} of ${cell.runs} passed${going} · ${cell.wallSeconds.toFixed(1)} s`;
      const us = arm.id === "engram" ? " us" : "";
      return `<div class="tape${us}"><span>${armName(arm.id, model.version, suite)}</span><b></b><canvas aria-hidden="true"></canvas><small>${small}</small></div>`;
    })
    .join("");
}

function prepare(element: Element, row: Row): Tape {
  const canvas = element.querySelector("canvas") as HTMLCanvasElement;
  const width = canvas.clientWidth;
  const size = Math.min(20, width / PER_ROW);
  const height = Math.ceil(row.squares / PER_ROW) * size;
  canvas.style.height = `${height}px`;
  const ctx = fit(canvas, width, height);
  ctx.fillStyle = cssVar(row.arm.color);
  return { ctx, size, row, shown: element.querySelector("b") as Element };
}

function fillTape({ ctx, size, row, shown }: Tape, upto: number): void {
  const { squares, cell, arm } = row;
  const strength = arm.id === "handoff" ? 0.55 : 1;
  ctx.clearRect(0, 0, PER_ROW * size, Math.ceil(squares / PER_ROW) * size);
  for (let n = 0; n < squares && n < upto; n++) {
    ctx.globalAlpha = strength * clamp((upto - n) / 6);
    const x = (n % PER_ROW) * size;
    ctx.fillRect(x, Math.floor(n / PER_ROW) * size, size * 0.74, size * 0.74);
  }
  const counted = upto < squares ? (cell.tokens * Math.floor(upto)) / squares : cell.tokens;
  shown.textContent = formatNumber(Math.round(counted));
}

/** Names the model, its verdict and the unit; says why when it has no runs of the task. */
function drawHead(model: ModelRun, suite: SuiteId): void {
  const { engram, scratch } = model.suites[suite] ?? {};
  const old = model.version === "1.5.0" ? " · 1.5.0 round" : "";
  byId("tapes-model").textContent = `${model.name}${old}`;
  const line = byId("verdict-line");
  const found = engram && scratch ? verdict(engram, scratch, suite) : undefined;
  say(line, found?.words ?? "");
  line.dataset.tone = found?.tone ?? "same";
  byId("unit").textContent =
    found && scratch
      ? `20 squares are ${baseline(suite).run}: ${formatNumber(scratch.tokens)} tokens`
      : "";
}

/** Draws one tape of squares per setup of the picked model, in the given motion mode. */
export function drawTapes(view: View, mode: Mode = "rest"): void {
  stop();
  const model = modelByKey(view.model);
  drawHead(model, view.suite);
  const host = byId("tapes");
  const rows = rowsOf(model, view.suite);
  if (!rows.length) {
    const why =
      model.version === "1.5.0" && view.suite === "relay"
        ? "Hand over ran only in the 1.6.0 round."
        : `${model.name} has no engram runs of this task yet.`;
    host.innerHTML = `<p class="none">${why}</p>`;
    return;
  }
  host.innerHTML = markup(model, view.suite, rows);
  const tapes = [...host.querySelectorAll(".tape")].map((element, i) =>
    prepare(element, rows[i] as Row),
  );
  const full = Math.max(...rows.map((row) => row.squares)) + 6;
  const fill = (upto: number) => {
    for (const tape of tapes) fillTape(tape, upto);
  };
  if (mode === "play" && moving()) {
    fill(0);
    stop = tween(1900, (t) => fill(t * full));
  } else fill(mode === "wait" ? 0 : full);
}
