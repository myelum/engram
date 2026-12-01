/**
 * The picked model's setups as squares, once for tokens read and once for time taken.
 * Twenty squares are the baseline, so both charts read the same way: fewer is better.
 */

import { byId, clamp, cssVar, fit } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import { type Cell, type ModelRun, PLANNED16, type SuiteId } from "../lib/rounds.ts";
import { type Mode, moving, tween } from "../motion.ts";
import { ARMS, type Arm, armName, baseline, limitOf, modelByKey, type View } from "./data.ts";

const PER_ROW = 20;
let stop = () => {};

type Row = { readonly arm: Arm; readonly cell: Cell };

type Note = (row: Row, model: ModelRun, suite: SuiteId) => string;

/** One of the two charts: where it draws, what it counts and the line under each setup. */
type Measure = {
  readonly host: string;
  readonly unit: string;
  readonly of: (cell: Cell) => number;
  readonly show: (value: number) => string;
  readonly note: Note;
};

const sample: Note = ({ cell }, model, suite) => {
  const going = model.version === "1.6.0" && cell.runs < PLANNED16[suite] ? " so far" : "";
  return `${cell.runs} runs${going}`;
};

const result: Note = ({ cell }, model, suite) => {
  const stopped = cell.wallSeconds >= limitOf(suite, model.version) ? " · hit the time limit" : "";
  return `${cell.passed} of ${cell.runs} passed${stopped}`;
};

const MEASURES: readonly Measure[] = [
  {
    host: "tapes",
    unit: "unit-tokens",
    of: (cell) => cell.tokens,
    show: (value) => formatNumber(Math.round(value)),
    note: sample,
  },
  {
    host: "tapes-time",
    unit: "unit-time",
    of: (cell) => cell.wallSeconds,
    show: (value) => `${value.toFixed(1)} s`,
    note: result,
  },
];

type Tape = {
  readonly ctx: CanvasRenderingContext2D;
  readonly size: number;
  readonly squares: number;
  readonly arm: Arm;
  readonly value: number;
  readonly show: (value: number) => string;
  readonly shown: Element;
};

/** The setups of one task; 1.4.0 stays in the table when the model also ran 1.5.0. */
function rowsOf(model: ModelRun, suite: SuiteId): readonly Row[] {
  const arms = model.suites[suite];
  if (!arms?.engram || !arms.scratch) return [];
  return ARMS.flatMap((arm) => {
    const cell = arms[arm.id];
    return cell && arm.id !== "older" ? [{ arm, cell }] : [];
  });
}

/** A value in twentieths of the baseline's. */
const squaresOf = (measure: Measure, cell: Cell, base: Cell) =>
  Math.max(1, Math.round((measure.of(cell) / measure.of(base)) * PER_ROW));

function markup(model: ModelRun, suite: SuiteId, rows: readonly Row[], measure: Measure): string {
  return rows
    .map((row) => {
      const us = row.arm.id === "engram" ? " us" : "";
      const name = armName(row.arm.id, model.version, suite);
      const small = measure.note(row, model, suite);
      return `<div class="tape${us}"><span>${name}</span><b></b><canvas aria-hidden="true"></canvas><small>${small}</small></div>`;
    })
    .join("");
}

/**
 * Sizes one setup's canvas. With the charts side by side it takes the longer one's height,
 * so the rows stay level.
 */
function prepare(element: Element, row: Row, measure: Measure, base: Cell): Tape {
  const canvas = element.querySelector("canvas") as HTMLCanvasElement;
  const width = canvas.clientWidth;
  const size = Math.min(20, width / PER_ROW);
  const level = window.matchMedia("(min-width: 921px)").matches ? MEASURES : [measure];
  const longest = Math.max(...level.map((m) => squaresOf(m, row.cell, base)));
  const height = Math.ceil(longest / PER_ROW) * size;
  canvas.style.height = `${height}px`;
  const ctx = fit(canvas, width, height);
  ctx.fillStyle = cssVar(row.arm.color);
  return {
    ctx,
    size,
    squares: squaresOf(measure, row.cell, base),
    arm: row.arm,
    value: measure.of(row.cell),
    show: measure.show,
    shown: element.querySelector("b") as Element,
  };
}

function fillTape({ ctx, size, squares, arm, value, show, shown }: Tape, upto: number): void {
  const strength = arm.id === "handoff" ? 0.55 : 1;
  ctx.clearRect(0, 0, PER_ROW * size, Math.ceil(squares / PER_ROW) * size);
  for (let n = 0; n < squares && n < upto; n++) {
    ctx.globalAlpha = strength * clamp((upto - n) / 6);
    const x = (n % PER_ROW) * size;
    ctx.fillRect(x, Math.floor(n / PER_ROW) * size, size * 0.74, size * 0.74);
  }
  shown.textContent = show(upto < squares ? (value * Math.floor(upto)) / squares : value);
}

/** Why a model has nothing to show for a task. */
function missing(model: ModelRun, suite: SuiteId): string {
  if (model.version === "1.5.0" && suite === "relay")
    return "Hand over ran only in the 1.6.0 round.";
  return `${model.name} has no engram runs of this task yet.`;
}

/** Draws both charts of the picked model, in the given motion mode. */
export function drawTapes(view: View, mode: Mode = "rest"): void {
  stop();
  const model = modelByKey(view.model);
  const rows = rowsOf(model, view.suite);
  const unit = `20 squares = ${baseline(view.suite).arm.toLowerCase()}`;
  for (const measure of MEASURES) {
    byId(measure.unit).textContent = rows.length ? unit : "";
    byId(measure.host).innerHTML = rows.length
      ? markup(model, view.suite, rows, measure)
      : `<p class="none">${missing(model, view.suite)}</p>`;
  }
  const base = model.suites[view.suite]?.scratch;
  if (!rows.length || !base) return;
  const tapes = MEASURES.flatMap((measure) =>
    [...byId(measure.host).querySelectorAll(".tape")].map((element, i) =>
      prepare(element, rows[i] as Row, measure, base),
    ),
  );
  const full = Math.max(...tapes.map((tape) => tape.squares)) + 6;
  const fill = (upto: number) => {
    for (const tape of tapes) fillTape(tape, upto);
  };
  if (mode === "play" && moving()) {
    fill(0);
    stop = tween(1900, (t) => fill(t * full));
  } else fill(mode === "wait" ? 0 : full);
}
