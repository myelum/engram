/** Prompt tokens as squares: every arm fills at the same pace, so the cheapest stops first. */

import { byId, clamp, cssVar, fit } from "../dom.ts";
import { formatNumber } from "../lib/format.ts";
import { type Mode, moving, tween } from "../motion.ts";
import { ARMS, rowsFor, SQUARE_TOKENS, type View } from "./data.ts";

const ROWS = 6;
let stop = () => {};

type Tape = {
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly cell: number;
  readonly total: number;
  readonly tokens: number;
  readonly shown: Element;
  readonly strength: number;
};

function fillTape(tape: Tape, upto: number, unit: number): void {
  const { ctx, width, cell, total, tokens, shown, strength } = tape;
  ctx.clearRect(0, 0, width, ROWS * cell);
  for (let n = 0; n < total && n < upto; n++) {
    ctx.globalAlpha = strength * clamp((upto - n) / 8);
    ctx.fillRect(Math.floor(n / ROWS) * cell, (n % ROWS) * cell, cell * 0.74, cell * 0.74);
  }
  const running = upto < total ? Math.min(tokens, Math.floor(upto) * unit) : tokens;
  shown.textContent = formatNumber(running);
}

/** Draws one tape of squares per arm, in the given motion mode. */
export function drawTapes(view: View, mode: Mode = "rest"): void {
  stop();
  const host = byId("tapes");
  const rows = rowsFor(view);
  const unit = SQUARE_TOKENS[view.suite];
  const perModel = rows[0]?.runs ?? 0;
  host.innerHTML = rows
    .map((row) => {
      const name = ARMS.find((a) => a.id === row.arm)?.name ?? row.arm;
      const us = row.arm === "engram" ? " us" : "";
      return `<div class="tape${us}"><span>${name}</span><b></b><canvas aria-hidden="true"></canvas><small>${row.passed} of ${perModel} passed · ${row.wallSeconds.toFixed(1)} s</small></div>`;
    })
    .join("");
  const counts = rows.map((row) => Math.round(row.tokens / unit));
  const cols = Math.ceil(Math.max(...counts) / ROWS);
  const tapes: Tape[] = [...host.querySelectorAll(".tape")].map((element, i) => {
    const row = rows[i] as (typeof rows)[number];
    const canvas = element.querySelector("canvas") as HTMLCanvasElement;
    const width = canvas.clientWidth;
    const cell = Math.min(9, width / cols);
    canvas.style.height = `${ROWS * cell}px`;
    const ctx = fit(canvas, width, ROWS * cell);
    ctx.fillStyle = cssVar(ARMS.find((a) => a.id === row.arm)?.color ?? "--muted");
    return {
      ctx,
      width,
      cell,
      total: counts[i] as number,
      tokens: row.tokens,
      shown: element.querySelector("b") as Element,
      strength: row.arm === "handoff" ? 0.55 : 1,
    };
  });
  const full = Math.max(...counts) + 8;
  const fill = (upto: number) => {
    for (const tape of tapes) fillTape(tape, upto, unit);
  };
  if (mode === "play" && moving()) {
    fill(0);
    stop = tween(1900, (t) => fill(t * full));
  } else fill(mode === "wait" ? 0 : full);
  byId("unit").textContent = `1 square is ${formatNumber(unit)} tokens`;
}
