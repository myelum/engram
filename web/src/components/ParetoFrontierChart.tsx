/**
 * Strict 0-based linear Pareto efficiency scatter chart (`Prompt Tokens` vs `Wall Time`).
 * Supports two apples-to-apples modes:
 * - `model`: All 5 identical-task methods for the selected model (v1.0, v1.3, v1.4, Handoff, Scratch).
 * - `evolution`: v1.0 -> v1.3 -> v1.4 trajectories across all 3 models on identical tasks.
 */

import { useState } from "react";
import {
  ABLATION_EVOLUTION_POINTS,
  type BenchmarkDataset,
  computeParetoFrontier,
  MODEL_TRAJECTORIES,
  niceAxisMax,
  type ParetoArm,
  type ParetoPoint,
} from "../lib/benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";

type ParetoMode = "model" | "evolution";

type ParetoFrontierChartProps = {
  readonly dataset: BenchmarkDataset;
};

const VB_W = 680;
const VB_H = 350;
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
  if (arm === "engram-v14") return "Engram v1.4";
  if (arm === "engram-v13") return "Engram v1.3";
  if (arm === "engram-v10") return "Engram v1.0";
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

/** Renders the 0-based linear Pareto scatter chart with identical-task trajectories. */
export function ParetoFrontierChart({ dataset }: ParetoFrontierChartProps) {
  const [mode, setMode] = useState<ParetoMode>("model");
  const points = mode === "model" ? dataset.paretoPoints : ABLATION_EVOLUTION_POINTS;
  const frontier = computeParetoFrontier(points);
  const frontierIds = new Set(frontier.map((p) => p.id));
  const pointById = new Map(points.map((p) => [p.id, p]));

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
    mode === "model"
      ? dataset.paretoCaption
      : "Identical-task v1.0 → v1.3 → v1.4 trajectories across all three models. Each subtle solid line connects one model from v1.0 boot down-and-left to v1.4 brief; Neon Medium ran on agy (~19k system prompt per turn).";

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
            aria-selected={mode === "model"}
            className={`bench-tab mono ${mode === "model" ? "bench-tab--active" : ""}`}
            onClick={() => {
              setMode("model");
              setFocusedId(null);
            }}
          >
            {dataset.tabLabel} (all methods)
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
            All 3 models: v1.0 → v1.4
          </button>
        </div>
      </div>

      <ul className="pareto-legend mono" aria-label="Chart marker legend">
        <li className="pareto-legend__item">
          <span className="pareto-swatch pareto-swatch--engram" aria-hidden="true" />
          Engram v1.4 (brief)
        </li>
        <li className="pareto-legend__item">
          <span className="pareto-swatch pareto-swatch--prior" aria-hidden="true" />
          Engram v1.3 / v1.0
        </li>
        {mode === "model" ? (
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

          {/* Per-model v1.0 -> v1.3 -> v1.4 trajectory lines in evolution mode */}
          {mode === "evolution"
            ? MODEL_TRAJECTORIES.map((traj) => {
                const pts = traj.pointIds
                  .map((id) => pointById.get(id))
                  .filter((p): p is ParetoPoint => p !== undefined);
                if (pts.length < 2) return null;
                const d = pts
                  .map(
                    (p, idx) =>
                      `${idx === 0 ? "M" : "L"}${sx(p.tokens).toFixed(1)},${sy(p.wallSeconds).toFixed(1)}`,
                  )
                  .join(" ");
                return <path key={traj.id} d={d} fill="none" className="pareto-trajectory" />;
              })
            : null}

          {frontierPath ? (
            <path d={frontierPath} fill="none" className="pareto-frontier-line" />
          ) : null}

          {points.map((point) => {
            const cx = sx(point.tokens);
            const cy = sy(point.wallSeconds);
            const isFrontier = frontierIds.has(point.id);
            const isSelected = activePoint?.id === point.id;
            const defaultRight = cx < VB_W - PAD.right - 125;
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

                {point.arm === "engram-v14" ? (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isFrontier ? 6.5 : 5.5}
                    className="pareto-dot--engram"
                  />
                ) : point.arm === "engram-v13" || point.arm === "engram-v10" ? (
                  <circle cx={cx} cy={cy} r={5} className="pareto-dot--prior" />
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

                <text
                  x={labelX}
                  y={labelY}
                  textAnchor={labelRight ? "start" : "end"}
                  className={`pareto-point-label ${
                    point.arm === "engram-v14" ? "pareto-point-label--engram" : ""
                  }`}
                >
                  {point.shortLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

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
