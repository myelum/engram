/**
 * Artificial Analysis-style interactive SVG Pareto Frontier comparing Engram against
 * Beads, manual prose handoffs, raw markdown plans, and cold no-memory starts.
 * Zero external chart libraries; monochromatic thermal palette only.
 */

import { type KeyboardEvent, useState } from "react";
import {
  buildParetoStepPath,
  computeParetoFrontier,
  formatCompactTokens,
  mapLinear,
  mapLog10,
  PARETO_VIEWS,
  type ParetoPoint,
  type ParetoViewId,
} from "../../lib/benchmark-data.ts";

const VIEW_BOX = { w: 760, h: 360 } as const;
const PLOT = { left: 74, right: 720, top: 42, bottom: 296 } as const;
const Y_TICKS = [0, 20, 40, 60, 80, 100] as const;

function renderMarker(point: ParetoPoint, x: number, y: number, isSelected: boolean) {
  const isLeader = point.category === "frontier-leader";
  const isEngram = point.category === "engram";
  const isLegacy = point.category === "legacy";

  if (isLeader) {
    return (
      <>
        <circle
          cx={x}
          cy={y}
          r={isSelected ? 12 : 9.5}
          className="bench-node__halo bench-node__halo--accent"
        />
        <circle
          cx={x}
          cy={y}
          r={isSelected ? 7.5 : 6.5}
          className="bench-node__fill bench-node__fill--leader"
        />
      </>
    );
  }

  if (isEngram) {
    const s = isSelected ? 7.5 : 6;
    const diamond = `M ${x} ${y - s} L ${x + s} ${y} L ${x} ${y + s} L ${x - s} ${y} Z`;
    return (
      <>
        {isSelected ? <circle cx={x} cy={y} r={11.5} className="bench-node__halo" /> : null}
        <path d={diamond} className="bench-node__fill bench-node__fill--engram" />
      </>
    );
  }

  if (isLegacy) {
    const r = isSelected ? 6.5 : 5.5;
    return (
      <>
        {isSelected ? <circle cx={x} cy={y} r={11} className="bench-node__halo" /> : null}
        <rect
          x={x - r}
          y={y - r}
          width={r * 2}
          height={r * 2}
          rx={1.5}
          className="bench-node__fill bench-node__fill--legacy"
        />
      </>
    );
  }

  return (
    <>
      {isSelected ? <circle cx={x} cy={y} r={11} className="bench-node__halo" /> : null}
      <circle
        cx={x}
        cy={y}
        r={isSelected ? 6.5 : 5.5}
        className="bench-node__fill bench-node__fill--baseline"
      />
    </>
  );
}

/** Interactive Artificial Analysis-style Pareto Frontier chamber with pinned readout. */
export function ParetoChart() {
  const [viewId, setViewId] = useState<ParetoViewId>("guarantees");
  const [selectedId, setSelectedId] = useState<string>(PARETO_VIEWS.guarantees.defaultSelectedId);

  const view = PARETO_VIEWS[viewId];
  const frontier = computeParetoFrontier(view.points);
  const frontierIdSet = new Set(frontier.map((p) => p.id));

  const projectX = (tokens: number) =>
    mapLog10(tokens, view.domainX[0], view.domainX[1], PLOT.left, PLOT.right);
  const projectY = (pct: number) => mapLinear(pct, 0, 100, PLOT.bottom, PLOT.top);

  const frontierCoords = frontier.map((point) => ({
    x: projectX(point.xTokens),
    y: projectY(point.yPercent),
  }));
  const stepPath = buildParetoStepPath(frontierCoords);
  const firstFrontier = frontierCoords[0];
  const lastFrontier = frontierCoords.at(-1);

  const selected = view.points.find((p) => p.id === selectedId) ?? view.points[0];

  function switchView(nextId: ParetoViewId) {
    setViewId(nextId);
    setSelectedId(PARETO_VIEWS[nextId].defaultSelectedId);
  }

  function handlePointKeyDown(event: KeyboardEvent<SVGGElement>, id: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setSelectedId(id);
    }
  }

  return (
    <article className="bench-panel glass-panel" aria-labelledby="pareto-chart-title">
      <div className="bench-panel__head">
        <div>
          <p className="eyebrow mono">Pareto Frontier · Cost vs. Continuity</p>
          <h3 id="pareto-chart-title" className="bench-panel__title">
            Token cost against machine-verified guarantees.
          </h3>
        </div>

        <div className="bench-tabs" role="tablist" aria-label="Pareto frontier perspective">
          {(["guarantees", "ab-experiment"] as const).map((id) => {
            const tab = PARETO_VIEWS[id];
            const active = id === viewId;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`bench-tab mono ${active ? "bench-tab--active" : ""}`}
                onClick={() => switchView(id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="bench-svg-frame">
        <svg
          className="bench-svg"
          viewBox={`0 0 ${VIEW_BOX.w} ${VIEW_BOX.h}`}
          role="img"
          aria-label={`${view.label} Pareto frontier scatter chart`}
        >
          <defs>
            <linearGradient id="pareto-optimal-shade" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.16" />
              <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.03" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Subtle optimal top-left quadrant highlight */}
          <rect
            x={PLOT.left}
            y={PLOT.top}
            width={(PLOT.right - PLOT.left) * 0.44}
            height={(PLOT.bottom - PLOT.top) * 0.48}
            rx={6}
            fill="url(#pareto-optimal-shade)"
          />

          {/* Horizontal Y gridlines & labels */}
          {Y_TICKS.map((tick) => {
            const y = projectY(tick);
            return (
              <g key={tick}>
                <line
                  x1={PLOT.left}
                  y1={y}
                  x2={PLOT.right}
                  y2={y}
                  className={tick === 0 ? "bench-axis-line" : "bench-grid-line"}
                />
                <text
                  x={PLOT.left - 12}
                  y={y + 4}
                  textAnchor="end"
                  className="bench-tick mono tabular"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {/* Vertical log10 X gridlines & labels */}
          {view.xTicks.map((tick) => {
            const x = projectX(tick);
            return (
              <g key={tick}>
                <line x1={x} y1={PLOT.top} x2={x} y2={PLOT.bottom} className="bench-grid-line" />
                <text
                  x={x}
                  y={PLOT.bottom + 20}
                  textAnchor="middle"
                  className="bench-tick mono tabular"
                >
                  {formatCompactTokens(tick)}
                </text>
              </g>
            );
          })}

          {/* Axis titles */}
          <text
            x={(PLOT.left + PLOT.right) / 2}
            y={VIEW_BOX.h - 10}
            textAnchor="middle"
            className="bench-axis-title mono"
          >
            {view.xAxisLabel}
          </text>
          <text
            x={18}
            y={(PLOT.top + PLOT.bottom) / 2}
            textAnchor="middle"
            transform={`rotate(-90 18 ${(PLOT.top + PLOT.bottom) / 2})`}
            className="bench-axis-title mono"
          >
            {view.yAxisLabel}
          </text>

          {/* Optimal corner callout */}
          <text
            x={PLOT.left + 12}
            y={viewId === "guarantees" ? PLOT.top + 108 : PLOT.top + 22}
            className="bench-optimal-label mono"
          >
            {view.optimalCallout}
          </text>

          {/* Pareto frontier step curve & dominance boundary ray */}
          {firstFrontier && lastFrontier ? (
            <g>
              <line
                x1={lastFrontier.x}
                y1={lastFrontier.y}
                x2={PLOT.right}
                y2={lastFrontier.y}
                className="bench-frontier-ray"
              />
              {frontierCoords.length > 1 ? (
                <path d={stepPath} className="bench-frontier-line" />
              ) : (
                <line
                  x1={firstFrontier.x}
                  y1={firstFrontier.y}
                  x2={firstFrontier.x}
                  y2={PLOT.bottom}
                  className="bench-frontier-ray"
                />
              )}
            </g>
          ) : null}

          {/* Data points (clickable & keyboard focusable) */}
          <g role="listbox" aria-label={`${view.label} data points`}>
            {view.points.map((point) => {
              const x = projectX(point.xTokens);
              const y = projectY(point.yPercent);
              const isSelected = selected?.id === point.id;
              const onFrontier = frontierIdSet.has(point.id);
              const labelX = x + point.labelDx;
              const labelY = y + point.labelDy;
              const needsLeader = Math.hypot(point.labelDx, point.labelDy) >= 22;

              return (
                <g
                  key={point.id}
                  role="option"
                  tabIndex={0}
                  aria-label={`${point.label}: ${point.primaryMetric}, ${point.guaranteesLabel}${onFrontier ? ", on Pareto frontier" : ""}`}
                  aria-selected={isSelected}
                  className={`bench-node ${isSelected ? "bench-node--selected" : ""}`}
                  onClick={() => setSelectedId(point.id)}
                  onMouseEnter={() => setSelectedId(point.id)}
                  onFocus={() => setSelectedId(point.id)}
                  onKeyDown={(event) => handlePointKeyDown(event, point.id)}
                >
                  <circle cx={x} cy={y} r={14} className="bench-node__hit" />
                  {needsLeader ? (
                    <line
                      x1={x}
                      y1={y}
                      x2={labelX + (point.labelAnchor === "end" ? -2 : 0)}
                      y2={labelY + (point.labelDy < 0 ? 4 : -4)}
                      className="bench-leader-line"
                    />
                  ) : null}
                  {renderMarker(point, x, y, isSelected)}
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor={point.labelAnchor}
                    className={`bench-point-label mono ${
                      point.category === "frontier-leader" || isSelected
                        ? "bench-point-label--strong"
                        : ""
                    }`}
                  >
                    {point.shortLabel}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {/* Accessible regime selector chips (guarantees touch reach & mobile readability) */}
      <fieldset className="bench-chip-row">
        <legend className="sr-only">Select benchmark regime</legend>
        {view.points.map((point) => {
          const active = selected?.id === point.id;
          const onFrontier = frontierIdSet.has(point.id);
          return (
            <button
              key={point.id}
              type="button"
              className={`bench-point-chip mono ${active ? "bench-point-chip--active" : ""}`}
              aria-pressed={active}
              onClick={() => setSelectedId(point.id)}
            >
              <span className={`bench-dot bench-dot--${point.category}`} aria-hidden="true" />
              <span>{point.shortLabel}</span>
              {onFrontier ? <span className="bench-frontier-tag">Pareto</span> : null}
            </button>
          );
        })}
      </fieldset>

      {/* Pinned detail inspector strip */}
      {selected ? (
        <div className="bench-inspector" aria-live="polite">
          <div className="bench-inspector__top">
            <div>
              <h4 className="bench-inspector__title">{selected.label}</h4>
              <p className="bench-inspector__summary">{selected.summary}</p>
            </div>
            <div className="bench-inspector__badges">
              <span
                className={`chip mono ${
                  selected.category === "frontier-leader" ? "chip--molten" : "chip--accent"
                }`}
              >
                {selected.primaryMetric}
              </span>
              <span className="chip mono">{selected.guaranteesLabel}</span>
            </div>
          </div>

          <div className="bench-inspector__meta mono">
            <span>{selected.secondaryMetric}</span>
            {selected.notes.map((note) => (
              <span key={note}>{note}</span>
            ))}
          </div>
        </div>
      ) : null}

      <p className="bench-methodology">{view.methodology}</p>
    </article>
  );
}
