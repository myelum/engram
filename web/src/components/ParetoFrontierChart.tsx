/**
 * Strict 0-based linear Pareto efficiency scatter chart (`Prompt Tokens` vs `Wall Time`).
 * Computes the true mathematical non-dominated frontier dynamically (`computeParetoFrontier`),
 * renders distinct shapes per method (filled circle = Engram, hollow ring = Written handoff,
 * diamond = Start from scratch), and exposes an interactive point readout without hiding key data.
 */

import { useState } from "react";
import {
  type BenchmarkExperiment,
  computeParetoFrontier,
  EVOLUTION_PARETO_POINTS,
  niceAxisMax,
  type ParetoArm,
  type ParetoPoint,
} from "../lib/benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";

type ParetoMode = "release" | "evolution";

type ParetoFrontierChartProps = {
  readonly experiment: BenchmarkExperiment;
};

const VB_W = 680;
const VB_H = 340;
const PAD = { top: 24, right: 28, bottom: 48, left: 60 } as const;
const PLOT_W = VB_W - PAD.left - PAD.right;
const PLOT_H = VB_H - PAD.top - PAD.bottom;

function formatTokTick(val: number): string {
  if (val === 0) return "0";
  if (val >= 1000) {
    const k = val / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(val);
}

function armDisplayName(arm: ParetoArm): string {
  if (arm === "engram") return "Engram CLI";
  if (arm === "handoff") return "Written handoff";
  return "Start from scratch";
}

function buildFrontierPath(
  frontier: readonly ParetoPoint[],
  sx: (tok: number) => number,
  sy: (sec: number) => number,
): string {
  const first = frontier[0];
  const last = frontier[frontier.length - 1];
  if (!first || !last) return "";
  return [
    `M${sx(first.tokens).toFixed(1)},${PAD.top.toFixed(1)}`,
    ...frontier.map((p) => `L${sx(p.tokens).toFixed(1)},${sy(p.wallSeconds).toFixed(1)}`),
    `L${(VB_W - PAD.right).toFixed(1)},${sy(last.wallSeconds).toFixed(1)}`,
  ].join(" ");
}

/** Renders the 0-based linear Pareto scatter chart for the selected release or v1.0->v1.4 evolution. */
export function ParetoFrontierChart({ experiment }: ParetoFrontierChartProps) {
  const [mode, setMode] = useState<ParetoMode>("release");
  const points = mode === "release" ? experiment.paretoPoints : EVOLUTION_PARETO_POINTS;
  const frontier = computeParetoFrontier(points);
  const frontierIds = new Set(frontier.map((p) => p.id));

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const activePoint: ParetoPoint | undefined =
    points.find((p) => p.id === focusedId) ?? frontier[0] ?? points[0];

  const maxX = niceAxisMax(Math.max(...points.map((p) => p.tokens)));
  const maxY = niceAxisMax(Math.max(...points.map((p) => p.wallSeconds)));

  const sx = (tok: number) => PAD.left + (tok / maxX) * PLOT_W;
  const sy = (sec: number) => PAD.top + PLOT_H - (sec / maxY) * PLOT_H;

  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxX * t));
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxY * t));
  const frontierPath = buildFrontierPath(frontier, sx, sy);

  const caption =
    mode === "release"
      ? experiment.paretoCaption
      : "Engram median points across releases (v1.0 → v1.3 → v1.4). Closer to bottom-left (0, 0) means fewer tokens and faster answers. Neon Medium ran on agy (~19k base system prompt per turn).";

  return (
    <article className="bench-card glass-panel" aria-labelledby="bench-pareto-title">
      <div className="bench-card__head">
        <div>
          <h3 id="bench-pareto-title" className="bench-card__title">
            Pareto efficiency frontier (tokens vs. time)
          </h3>
          <p className="bench-card__sub mono">
            Strict 0-based linear axes · bottom-left is faster and cheaper · dashed line marks
            non-dominated points
          </p>
        </div>

        <div className="bench-tabs" role="tablist" aria-label="Pareto chart scope">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "release"}
            className={`bench-tab mono ${mode === "release" ? "bench-tab--active" : ""}`}
            onClick={() => {
              setMode("release");
              setFocusedId(null);
            }}
          >
            {experiment.tabLabel} (all scenarios)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "evolution"}
            className={`bench-tab mono ${mode === "evolution" ? "bench-tab--active" : ""}`}
            onClick={() => {
              setMode("evolution");
              setFocusedId(null);
            }}
          >
            Engram v1.0 → v1.4 evolution
          </button>
        </div>
      </div>

      <ul className="pareto-legend mono" aria-label="Chart marker legend">
        <li className="pareto-legend__item">
          <span className="pareto-swatch pareto-swatch--engram" aria-hidden="true" />
          Engram CLI
        </li>
        {mode === "release" ? (
          <>
            <li className="pareto-legend__item">
              <span className="pareto-swatch pareto-swatch--handoff" aria-hidden="true" />
              Written handoff
            </li>
            <li className="pareto-legend__item">
              <span className="pareto-swatch pareto-swatch--scratch" aria-hidden="true" />
              Start from scratch
            </li>
          </>
        ) : null}
        <li className="pareto-legend__item">
          <span className="pareto-swatch pareto-swatch--frontier" aria-hidden="true" />
          Pareto frontier
        </li>
      </ul>

      <div className="pareto-svg-wrap">
        <svg
          className="pareto-svg"
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          role="img"
          aria-label="Pareto efficiency scatter plot of median prompt tokens versus median wall time"
        >
          {yTicks.map((val) => {
            const y = sy(val);
            return (
              <g key={`y-${val}`}>
                <line
                  x1={PAD.left}
                  x2={VB_W - PAD.right}
                  y1={y}
                  y2={y}
                  className={val === 0 ? "pareto-axis-line" : "pareto-grid-line"}
                />
                <text x={PAD.left - 10} y={y + 4} textAnchor="end" className="pareto-tick">
                  {val}s
                </text>
              </g>
            );
          })}

          {xTicks.map((val) => {
            const x = sx(val);
            return (
              <g key={`x-${val}`}>
                <line
                  x1={x}
                  x2={x}
                  y1={PAD.top}
                  y2={PAD.top + PLOT_H}
                  className={val === 0 ? "pareto-axis-line" : "pareto-grid-line"}
                />
                <text x={x} y={PAD.top + PLOT_H + 18} textAnchor="middle" className="pareto-tick">
                  {formatTokTick(val)}
                </text>
              </g>
            );
          })}

          <text
            x={PAD.left + PLOT_W / 2}
            y={VB_H - 8}
            textAnchor="middle"
            className="pareto-axis-label"
          >
            Median prompt tokens (0-based linear)
          </text>
          <text
            x={16}
            y={PAD.top + PLOT_H / 2}
            textAnchor="middle"
            transform={`rotate(-90 16 ${PAD.top + PLOT_H / 2})`}
            className="pareto-axis-label"
          >
            Wall time (s)
          </text>
          <text x={PAD.left + 8} y={PAD.top + PLOT_H - 8} className="pareto-ideal-tag">
            ↙ ideal (0, 0)
          </text>

          {frontierPath ? (
            <path d={frontierPath} fill="none" className="pareto-frontier-line" />
          ) : null}

          {points.map((point) => {
            const cx = sx(point.tokens);
            const cy = sy(point.wallSeconds);
            const isFrontier = frontierIds.has(point.id);
            const isSelected = activePoint?.id === point.id;
            const showLabel = mode === "evolution" || isFrontier || isSelected;
            const defaultRight = cx < VB_W - PAD.right - 135;
            const pos = point.labelPos ?? (defaultRight ? "tr" : "tl");
            const labelRight = pos === "tr" || pos === "br";
            const labelBelow = pos === "br" || pos === "bl" || cy < PAD.top + 18;
            const labelX = labelRight ? cx + 10 : cx - 10;
            const labelY = labelBelow ? cy + 16 : cy - 10;

            return (
              <g key={point.id} className="pareto-point">
                <title>
                  {`${point.label}: ${formatNumber(point.tokens)} tokens, ${point.wallSeconds}s (${point.passText})`}
                </title>
                {isSelected ? (
                  <circle cx={cx} cy={cy} r={11} className="pareto-focus-ring" />
                ) : null}

                {point.arm === "engram" ? (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isFrontier ? 6.5 : 5.5}
                    className="pareto-dot--engram"
                  />
                ) : point.arm === "handoff" ? (
                  <circle cx={cx} cy={cy} r={5.5} className="pareto-dot--handoff" />
                ) : (
                  <rect
                    x={cx - 4.5}
                    y={cy - 4.5}
                    width={9}
                    height={9}
                    transform={`rotate(45 ${cx} ${cy})`}
                    className="pareto-dot--scratch"
                  />
                )}

                {showLabel ? (
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor={labelRight ? "start" : "end"}
                    className={`pareto-point-label ${
                      point.arm === "engram" ? "pareto-point-label--engram" : ""
                    }`}
                  >
                    {point.shortLabel}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Keyboard-accessible point selector chips & live detail bar */}
      <fieldset className="pareto-chips">
        <legend className="pareto-chips__legend mono">Inspect point:</legend>
        {points.map((point) => {
          const isSelected = activePoint?.id === point.id;
          return (
            <button
              key={point.id}
              type="button"
              className={`pareto-chip mono ${isSelected ? "pareto-chip--active" : ""}`}
              aria-pressed={isSelected}
              onClick={() => setFocusedId(point.id)}
              onMouseEnter={() => setFocusedId(point.id)}
            >
              {point.shortLabel}
            </button>
          );
        })}
      </fieldset>

      {activePoint ? (
        <div className="pareto-readout mono tabular" aria-live="polite">
          <span className="pareto-readout__title">{activePoint.label}</span>
          <span aria-hidden="true">·</span>
          <span>{formatNumber(activePoint.tokens)} tok</span>
          <span aria-hidden="true">·</span>
          <span>{activePoint.wallSeconds.toFixed(2)} s</span>
          <span aria-hidden="true">·</span>
          <span>{activePoint.passText}</span>
          {frontierIds.has(activePoint.id) ? (
            <span className="pareto-readout__badge">On Pareto frontier</span>
          ) : (
            <span className="pareto-readout__muted">{armDisplayName(activePoint.arm)}</span>
          )}
        </div>
      ) : null}

      <p className="bench-caption mono">{caption}</p>
    </article>
  );
}
