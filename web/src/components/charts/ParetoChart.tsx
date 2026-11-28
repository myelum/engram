/**
 * Artificial Analysis-style interactive SVG Pareto Frontier comparing Engram against
 * Beads, manual prose handoffs, raw markdown plans, and cold no-memory starts.
 * Supports 1-click Frontier Zoom (350–2,500 tok) and non-overlapping callout pills.
 */

import { type KeyboardEvent, useState } from "react";
import {
  buildParetoStepPath,
  computeParetoFrontier,
  filterPointsInDomain,
  formatCompactTokens,
  mapLinear,
  mapLog10,
  PARETO_VIEWS,
  type ParetoPoint,
  type ParetoScaleId,
  type ParetoViewId,
} from "../../lib/benchmark-data.ts";
import {
  buildLeaderPath,
  EXPERIMENT_CALLOUTS,
  FULL_CALLOUTS,
  PARETO_PILL_H as PILL_H,
  PARETO_PLOT as PLOT,
  PARETO_VIEW_BOX as VIEW_BOX,
  PARETO_Y_TICKS as Y_TICKS,
  ZOOM_CALLOUTS,
} from "../../lib/chart-layout.ts";

function renderMarker(point: ParetoPoint, x: number, y: number, isSelected: boolean) {
  const haloClass =
    point.category === "frontier-leader"
      ? "bench-node__halo bench-node__halo--accent"
      : "bench-node__halo";
  const halo = isSelected ? <circle cx={x} cy={y} r={11.5} className={haloClass} /> : null;

  if (point.category === "frontier-leader") {
    return (
      <>
        {halo}
        <circle
          cx={x}
          cy={y}
          r={isSelected ? 8 : 7}
          className="bench-node__fill bench-node__fill--leader"
        />
      </>
    );
  }
  if (point.category === "engram") {
    const s = isSelected ? 8 : 6.5;
    return (
      <>
        {halo}
        <path
          d={`M ${x} ${y - s} L ${x + s} ${y} L ${x} ${y + s} L ${x - s} ${y} Z`}
          className="bench-node__fill bench-node__fill--engram"
        />
      </>
    );
  }
  if (point.category === "legacy") {
    const r = isSelected ? 7 : 6;
    return (
      <>
        {halo}
        <rect
          x={x - r}
          y={y - r}
          width={r * 2}
          height={r * 2}
          rx={2}
          className="bench-node__fill bench-node__fill--legacy"
        />
      </>
    );
  }
  return (
    <>
      {halo}
      <circle
        cx={x}
        cy={y}
        r={isSelected ? 7 : 6}
        className="bench-node__fill bench-node__fill--baseline"
      />
    </>
  );
}

/** Interactive Artificial Analysis-style Pareto Frontier chamber with 1-click Frontier Zoom. */
export function ParetoChart() {
  const [viewId, setViewId] = useState<ParetoViewId>("guarantees");
  const [scaleId, setScaleId] = useState<ParetoScaleId>("full");
  const [selectedId, setSelectedId] = useState<string>(PARETO_VIEWS.guarantees.defaultSelectedId);

  const view = PARETO_VIEWS[viewId];
  const isZoomed = scaleId === "frontier" && view.zoomFrontier !== undefined;
  const activeDomainX = isZoomed && view.zoomFrontier ? view.zoomFrontier.domainX : view.domainX;
  const activeXTicks = isZoomed && view.zoomFrontier ? view.zoomFrontier.xTicks : view.xTicks;
  const activeXAxisLabel =
    isZoomed && view.zoomFrontier ? view.zoomFrontier.xAxisLabel : view.xAxisLabel;

  const visiblePoints = filterPointsInDomain(view.points, activeDomainX);
  const hiddenCount = view.points.length - visiblePoints.length;
  const frontier = computeParetoFrontier(visiblePoints);
  const frontierIdSet = new Set(frontier.map((p) => p.id));

  const callouts =
    viewId === "ab-experiment" ? EXPERIMENT_CALLOUTS : isZoomed ? ZOOM_CALLOUTS : FULL_CALLOUTS;

  const projectX = (tokens: number) =>
    mapLog10(tokens, activeDomainX[0], activeDomainX[1], PLOT.left, PLOT.right);
  const projectY = (pct: number) => mapLinear(pct, 0, 100, PLOT.bottom, PLOT.top);

  const frontierCoords = frontier.map((point) => ({
    x: projectX(point.xTokens),
    y: projectY(point.yPercent),
  }));
  const stepPath = buildParetoStepPath(frontierCoords);
  const firstFrontier = frontierCoords[0];
  const lastFrontier = frontierCoords.at(-1);

  const selected = view.points.find((p) => p.id === selectedId) ?? view.points[0];
  const orderedVisible = [...visiblePoints].sort((a, b) =>
    a.id === selected?.id ? 1 : b.id === selected?.id ? -1 : 0,
  );

  function switchView(nextId: ParetoViewId) {
    setViewId(nextId);
    setScaleId("full");
    setSelectedId(PARETO_VIEWS[nextId].defaultSelectedId);
  }

  function switchScale(nextScale: ParetoScaleId) {
    setScaleId(nextScale);
    if (nextScale === "frontier" && view.zoomFrontier) {
      const [minX, maxX] = view.zoomFrontier.domainX;
      const current = view.points.find((p) => p.id === selectedId);
      if (current && (current.xTokens < minX || current.xTokens > maxX)) {
        setSelectedId(view.defaultSelectedId);
      }
    }
  }

  function selectFromChip(point: ParetoPoint) {
    if (isZoomed && view.zoomFrontier) {
      const [minX, maxX] = view.zoomFrontier.domainX;
      if (point.xTokens < minX || point.xTokens > maxX) {
        setScaleId("full");
      }
    }
    setSelectedId(point.id);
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

        <div className="bench-controls">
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

          {view.zoomFrontier ? (
            <fieldset className="bench-scale-group">
              <legend className="sr-only">Pareto x-axis token scale</legend>
              <button
                type="button"
                aria-pressed={!isZoomed}
                className={`bench-scale-btn mono ${!isZoomed ? "bench-scale-btn--active" : ""}`}
                onClick={() => switchScale("full")}
              >
                Full (300–300k)
              </button>
              <button
                type="button"
                aria-pressed={isZoomed}
                className={`bench-scale-btn mono ${isZoomed ? "bench-scale-btn--active" : ""}`}
                onClick={() => switchScale("frontier")}
              >
                Zoom Frontier (350–2,500 tok)
              </button>
            </fieldset>
          ) : null}
        </div>
      </div>

      <div className="bench-svg-frame">
        <svg
          className="bench-svg"
          viewBox={`0 0 ${VIEW_BOX.w} ${VIEW_BOX.h}`}
          role="img"
          aria-label={`${view.label} Pareto frontier scatter chart${isZoomed ? " zoomed to 350–2,500 tokens" : ""}`}
        >
          <defs>
            <linearGradient id="pareto-optimal-shade" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.16" />
              <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.03" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>

          <rect
            x={PLOT.left}
            y={PLOT.top}
            width={(PLOT.right - PLOT.left) * 0.44}
            height={(PLOT.bottom - PLOT.top) * 0.48}
            rx={6}
            fill="url(#pareto-optimal-shade)"
          />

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
                  x={PLOT.left - 14}
                  y={y + 4.5}
                  textAnchor="end"
                  className="bench-tick mono tabular"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {activeXTicks.map((tick) => {
            const x = projectX(tick);
            return (
              <g key={tick}>
                <line x1={x} y1={PLOT.top} x2={x} y2={PLOT.bottom} className="bench-grid-line" />
                <text
                  x={x}
                  y={PLOT.bottom + 24}
                  textAnchor="middle"
                  className="bench-tick mono tabular"
                >
                  {formatCompactTokens(tick)}
                </text>
              </g>
            );
          })}

          <text
            x={(PLOT.left + PLOT.right) / 2}
            y={VIEW_BOX.h - 12}
            textAnchor="middle"
            className="bench-axis-title mono"
          >
            {activeXAxisLabel}
          </text>
          <text
            x={22}
            y={(PLOT.top + PLOT.bottom) / 2}
            textAnchor="middle"
            transform={`rotate(-90 22 ${(PLOT.top + PLOT.bottom) / 2})`}
            className="bench-axis-title mono"
          >
            {view.yAxisLabel}
          </text>

          <text
            x={PLOT.left + 14}
            y={viewId === "guarantees" ? 224 : 84}
            className="bench-optimal-label mono"
          >
            {view.optimalCallout}
          </text>

          {isZoomed && hiddenCount > 0 ? (
            <text x={PLOT.right - 8} y={224} textAnchor="end" className="bench-zoom-hint mono">
              +{hiddenCount} baselines (14.8k–230.6k tok) in Full scale →
            </text>
          ) : null}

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

          <g role="listbox" aria-label={`${view.label} data points`}>
            {orderedVisible.map((point) => {
              const spec = callouts[point.id];
              const mx = projectX(point.xTokens) + (spec?.markerDx ?? 0);
              const my = projectY(point.yPercent);
              const isSelected = selected?.id === point.id;
              const isLeader = point.category === "frontier-leader";
              const onFrontier = frontierIdSet.has(point.id);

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
                  {spec ? (
                    <path
                      d={buildLeaderPath(mx, my, spec)}
                      className={`bench-leader-line ${isSelected ? "bench-leader-line--active" : ""}`}
                    />
                  ) : null}
                  <circle cx={mx} cy={my} r={15} className="bench-node__hit" />
                  {renderMarker(point, mx, my, isSelected)}
                  {spec ? (
                    <g className="bench-pill-group">
                      <rect
                        x={spec.pillX - spec.pillW / 2}
                        y={spec.pillY - PILL_H / 2}
                        width={spec.pillW}
                        height={PILL_H}
                        rx={PILL_H / 2}
                        className={`bench-pill ${
                          isSelected ? "bench-pill--selected" : isLeader ? "bench-pill--leader" : ""
                        }`}
                      />
                      <text
                        x={spec.pillX}
                        y={spec.pillY + 4.5}
                        textAnchor="middle"
                        className={`bench-point-label mono tabular ${
                          isLeader || isSelected ? "bench-point-label--strong" : ""
                        }`}
                      >
                        {spec.text}
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })}
          </g>
        </svg>
      </div>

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
              onClick={() => selectFromChip(point)}
            >
              <span className={`bench-dot bench-dot--${point.category}`} aria-hidden="true" />
              <span>{point.shortLabel}</span>
              {onFrontier ? <span className="bench-frontier-tag">Pareto</span> : null}
            </button>
          );
        })}
      </fieldset>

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
