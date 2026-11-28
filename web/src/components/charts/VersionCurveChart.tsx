/**
 * Two-panel version evolution and Merkle scaling chamber answering "is it exponential or not?":
 * Panel A shows order-of-magnitude step jumps across 4 measured dimensions; Panel B plots
 * sublinear cold boot latency (10 -> 100 -> 500 snapshots) alongside the 50 ms warm MCP gate.
 */

import { type KeyboardEvent, useState } from "react";
import { mapLinear, mapLog10 } from "../../lib/benchmark-data.ts";
import {
  MERKLE_SCALING_POINTS,
  VERSION_DIMENSIONS,
  type VersionBarItem,
  type VersionDimensionId,
  WARM_MCP_CONCURRENT_P95_MS,
  WARM_MCP_GATE_MS,
  WARM_MCP_SINGLE_P95_MS,
} from "../../lib/benchmark-datasets.ts";
import {
  getScaleLabelLayout,
  SCALE_PLOT,
  SCALE_VB,
  SCALE_Y_TICKS,
} from "../../lib/chart-layout.ts";
import { InlineCodeText } from "../InlineCodeText.tsx";

type ScalingSelection = 10 | 100 | 500 | "mcp";

function computeBarPercent(
  item: VersionBarItem,
  items: readonly VersionBarItem[],
  scale: "linear" | "log",
): number {
  const maxVal = Math.max(...items.map((i) => i.value));
  if (scale === "linear") {
    return Math.max(8, (item.value / maxVal) * 100);
  }
  const minVal = Math.min(...items.map((i) => i.value));
  const floor = Math.max(0.05, minVal * 0.45);
  return Math.max(10, mapLog10(item.value, floor, maxVal, 12, 100));
}

function buildPolyline(coords: readonly { readonly x: number; readonly y: number }[]): string {
  return coords
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(" ");
}

/** Side-by-side step-jump comparison and sublinear Merkle scaling curve. */
export function VersionCurveChart() {
  const [dimId, setDimId] = useState<VersionDimensionId>("warm-index");
  const [scaleSelection, setScaleSelection] = useState<ScalingSelection>(500);

  const dimension = VERSION_DIMENSIONS.find((d) => d.id === dimId) ?? VERSION_DIMENSIONS[0];

  const projX = (snaps: number) => mapLinear(snaps, -35, 590, SCALE_PLOT.left, SCALE_PLOT.right);
  const projY = (ms: number) => mapLinear(ms, 0, 120, SCALE_PLOT.bottom, SCALE_PLOT.top);

  const p50Coords = MERKLE_SCALING_POINTS.map((p) => ({
    x: projX(p.snapshots),
    y: projY(p.bootP50Ms),
  }));
  const p95Coords = MERKLE_SCALING_POINTS.map((p) => ({
    x: projX(p.snapshots),
    y: projY(p.bootP95Ms),
  }));
  const gateY = projY(WARM_MCP_GATE_MS);
  const mcpY = projY(WARM_MCP_SINGLE_P95_MS);
  const check500 = MERKLE_SCALING_POINTS.at(-1);

  const activeScaleNote =
    scaleSelection === "mcp"
      ? `Warm MCP outline p95 holds at ${WARM_MCP_SINGLE_P95_MS.toFixed(2)} ms single-agent and ${WARM_MCP_CONCURRENT_P95_MS.toFixed(2)} ms across 2 concurrent agents — 9× below the ${WARM_MCP_GATE_MS} ms service gate.`
      : (MERKLE_SCALING_POINTS.find((p) => p.snapshots === scaleSelection)?.note ?? "");

  function onScaleKeyDown(event: KeyboardEvent<SVGGElement>, target: ScalingSelection) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setScaleSelection(target);
    }
  }

  return (
    <div className="bench-two-col">
      {/* Panel A: Order-of-Magnitude Step Jumps */}
      <article className="bench-panel glass-panel" aria-labelledby="version-jumps-title">
        <div className="bench-panel__head bench-panel__head--stacked">
          <div>
            <p className="eyebrow mono">Version Evolution · Step Jumps</p>
            <h3 id="version-jumps-title" className="bench-panel__title">
              Where the 9×–351× wins come from.
            </h3>
          </div>

          <div className="bench-tabs" role="tablist" aria-label="Benchmark dimension">
            {VERSION_DIMENSIONS.map((dim) => {
              const active = dim.id === dimId;
              return (
                <button
                  key={dim.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`bench-tab mono ${active ? "bench-tab--active" : ""}`}
                  onClick={() => setDimId(dim.id)}
                >
                  {dim.label}
                </button>
              );
            })}
          </div>
        </div>

        {dimension ? (
          <div className="bench-bars-wrap">
            <div className="bench-bars__subhead">
              <p className="bench-bars__headline">{dimension.headline}</p>
              <span className="chip mono">
                {dimension.scale === "log" ? "log₁₀ visual bar" : "linear visual bar"}
              </span>
            </div>

            <ol className="bench-bar-list" aria-label={`${dimension.label} comparison`}>
              {dimension.items.map((item) => {
                const widthPct = computeBarPercent(item, dimension.items, dimension.scale);
                return (
                  <li key={item.id} className={`bench-bar-row bench-bar-row--${item.tone}`}>
                    <div className="bench-bar-row__top">
                      <span className="bench-bar-row__label">
                        <span className="bench-bar-row__stage mono">{item.stage}</span>
                        <span>
                          <InlineCodeText text={item.label} />
                        </span>
                      </span>
                      <span className="bench-bar-row__numbers mono tabular">
                        <strong>{item.formattedValue}</strong>
                        <span className={`bench-delta bench-delta--${item.tone}`}>
                          {item.deltaBadge}
                        </span>
                      </span>
                    </div>

                    <div className="bench-bar-track" aria-hidden="true">
                      <span
                        className={`bench-bar-fill bench-bar-fill--${item.tone}`}
                        style={{ width: `${widthPct.toFixed(1)}%` }}
                      />
                    </div>
                    <p className="bench-bar-row__detail">{item.detail}</p>
                  </li>
                );
              })}
            </ol>

            <p className="bench-methodology">
              <InlineCodeText text={dimension.caption} />
            </p>
          </div>
        ) : null}
      </article>

      {/* Panel B: Sublinear Scaling Curve */}
      <article className="bench-panel glass-panel" aria-labelledby="scaling-curve-title">
        <div className="bench-panel__head bench-panel__head--stacked">
          <div>
            <p className="eyebrow mono">Merkle History Scaling · 10 → 500 Snapshots</p>
            <h3 id="scaling-curve-title" className="bench-panel__title">
              Sublinear latency as ledger history grows 50×.
            </h3>
          </div>
          <span className="chip chip--accent mono">
            Warm MCP p95: 5.36 ms (9× below 50 ms gate)
          </span>
        </div>

        <div className="bench-svg-frame">
          <svg
            className="bench-svg"
            viewBox={`0 0 ${SCALE_VB.w} ${SCALE_VB.h}`}
            role="img"
            aria-label="Sublinear cold boot latency from 10 to 500 Merkle snapshots compared against 50 ms warm MCP gate"
          >
            {/* Horizontal gridlines */}
            {SCALE_Y_TICKS.map((ms) => {
              const y = projY(ms);
              const isGate = ms === WARM_MCP_GATE_MS;
              return (
                <g key={ms}>
                  <line
                    x1={SCALE_PLOT.left}
                    y1={y}
                    x2={SCALE_PLOT.right}
                    y2={y}
                    className={
                      isGate ? "bench-gate-line" : ms === 0 ? "bench-axis-line" : "bench-grid-line"
                    }
                  />
                  <text
                    x={SCALE_PLOT.left - 10}
                    y={y + 4}
                    textAnchor="end"
                    className={`bench-tick mono tabular ${isGate ? "bench-tick--accent" : ""}`}
                  >
                    {ms} ms
                  </text>
                </g>
              );
            })}

            {/* X-axis ticks for 10, 100, 500 */}
            {MERKLE_SCALING_POINTS.map((pt) => {
              const x = projX(pt.snapshots);
              return (
                <g key={pt.snapshots}>
                  <line
                    x1={x}
                    y1={SCALE_PLOT.top}
                    x2={x}
                    y2={SCALE_PLOT.bottom}
                    className="bench-grid-line"
                  />
                  <text
                    x={x}
                    y={SCALE_PLOT.bottom + 20}
                    textAnchor="middle"
                    className="bench-tick mono tabular"
                  >
                    {pt.snapshots}
                  </text>
                </g>
              );
            })}

            <text
              x={(SCALE_PLOT.left + SCALE_PLOT.right) / 2}
              y={SCALE_VB.h - 10}
              textAnchor="middle"
              className="bench-axis-title mono"
            >
              Merkle Snapshot Depth (linear scale — 50× growth)
            </text>

            {/* 50 ms warm MCP service gate annotation */}
            <text
              x={SCALE_PLOT.right - 6}
              y={gateY + 21}
              textAnchor="end"
              className="bench-gate-label mono"
            >
              50 ms warm MCP gate
            </text>

            {/* Warm MCP p95 horizontal floor band */}
            <g role="listbox" aria-label="Merkle scaling and warm MCP checkpoints">
              <g
                role="option"
                tabIndex={0}
                aria-label={`Warm MCP outline p95: ${WARM_MCP_SINGLE_P95_MS} ms single agent, ${WARM_MCP_CONCURRENT_P95_MS} ms concurrent`}
                aria-selected={scaleSelection === "mcp"}
                className="bench-node"
                onClick={() => setScaleSelection("mcp")}
                onMouseEnter={() => setScaleSelection("mcp")}
                onFocus={() => setScaleSelection("mcp")}
                onKeyDown={(e) => onScaleKeyDown(e, "mcp")}
              >
                <line
                  x1={SCALE_PLOT.left}
                  y1={mcpY}
                  x2={SCALE_PLOT.right}
                  y2={mcpY}
                  className="bench-mcp-line"
                />
                <circle cx={260} cy={mcpY} r={5} className="bench-mcp-dot" />
                <text
                  x={SCALE_PLOT.right - 6}
                  y={mcpY - 10}
                  textAnchor="end"
                  className="bench-mcp-label mono"
                >
                  Warm MCP p95: 5.36 ms (5.50 ms 2-agent)
                </text>
              </g>

              {/* Cold boot p95 (dashed warm ash) & p50 (solid thermal amber) */}
              <path
                d={buildPolyline(p95Coords)}
                className="bench-series-line bench-series-line--p95"
              />
              <path
                d={buildPolyline(p50Coords)}
                className="bench-series-line bench-series-line--p50"
              />

              {/* engram check at 500 snaps */}
              {check500 && check500.checkMs !== null ? (
                <g>
                  <line
                    x1={projX(500)}
                    y1={projY(check500.bootP95Ms)}
                    x2={projX(500)}
                    y2={projY(check500.checkMs)}
                    className="bench-leader-line"
                  />
                  <rect
                    x={projX(500) - 5.5}
                    y={projY(check500.checkMs) - 5.5}
                    width={11}
                    height={11}
                    rx={2}
                    className="bench-node__fill bench-node__fill--legacy"
                  />
                  <text
                    x={projX(500) - 14}
                    y={projY(check500.checkMs) + 4}
                    textAnchor="end"
                    className="bench-point-label mono"
                  >
                    engram check (500): 109.8 ms
                  </text>
                </g>
              ) : null}

              {/* Interactive snapshot nodes */}
              {MERKLE_SCALING_POINTS.map((pt) => {
                const x = projX(pt.snapshots);
                const y50 = projY(pt.bootP50Ms);
                const y95 = projY(pt.bootP95Ms);
                const selected = scaleSelection === pt.snapshots;
                const layout = getScaleLabelLayout(pt.snapshots, x, y95, y50);

                return (
                  <g
                    key={pt.snapshots}
                    role="option"
                    tabIndex={0}
                    aria-label={`${pt.snapshots} Merkle snapshots: cold boot p50 ${pt.bootP50Ms} ms, p95 ${pt.bootP95Ms} ms`}
                    aria-selected={selected}
                    className={`bench-node ${selected ? "bench-node--selected" : ""}`}
                    onClick={() => setScaleSelection(pt.snapshots as 10 | 100 | 500)}
                    onMouseEnter={() => setScaleSelection(pt.snapshots as 10 | 100 | 500)}
                    onFocus={() => setScaleSelection(pt.snapshots as 10 | 100 | 500)}
                    onKeyDown={(e) => onScaleKeyDown(e, pt.snapshots as 10 | 100 | 500)}
                  >
                    <line
                      x1={layout.p95Leader[0]}
                      y1={layout.p95Leader[1]}
                      x2={layout.p95Leader[2]}
                      y2={layout.p95Leader[3]}
                      className="bench-leader-line"
                    />
                    {layout.p50Leader ? (
                      <line
                        x1={layout.p50Leader[0]}
                        y1={layout.p50Leader[1]}
                        x2={layout.p50Leader[2]}
                        y2={layout.p50Leader[3]}
                        className="bench-leader-line"
                      />
                    ) : null}
                    <circle cx={x} cy={y50} r={14} className="bench-node__hit" />
                    <circle
                      cx={x}
                      cy={y95}
                      r={4.5}
                      className="bench-node__fill bench-node__fill--engram"
                    />
                    {selected ? (
                      <circle
                        cx={x}
                        cy={y50}
                        r={10.5}
                        className="bench-node__halo bench-node__halo--accent"
                      />
                    ) : null}
                    <circle
                      cx={x}
                      cy={y50}
                      r={selected ? 6.5 : 5.5}
                      className="bench-node__fill bench-node__fill--leader"
                    />
                    <text
                      x={layout.p95X}
                      y={layout.p95Y}
                      textAnchor={layout.p95Anchor}
                      className="bench-point-label mono tabular"
                    >
                      p95 {pt.bootP95Ms}
                    </text>
                    <text
                      x={layout.p50X}
                      y={layout.p50Y}
                      textAnchor={layout.p50Anchor}
                      className="bench-point-label bench-point-label--strong mono tabular"
                    >
                      p50 {pt.bootP50Ms}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>

        <div className="bench-scale-note" aria-live="polite">
          <span className="bench-scale-note__badge mono">Sublinear scaling</span>
          <p>
            <strong>No exponential decay as history grows.</strong>{" "}
            <InlineCodeText text={activeScaleNote} />
          </p>
        </div>
      </article>
    </div>
  );
}
