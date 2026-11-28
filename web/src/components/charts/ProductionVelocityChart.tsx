/**
 * Live 14-hour production sprint velocity chart (06:38 -> 15:42 active Wave-1 sprint)
 * paired with a 4-cell Honest Field Telemetry Strip and candid architectural takeaway.
 */

import { type KeyboardEvent, useState } from "react";
import { mapLinear } from "../../lib/benchmark-data.ts";
import {
  CANDID_TAKEAWAY,
  FIELD_TELEMETRY_METRICS,
  PRODUCTION_VELOCITY_POINTS,
} from "../../lib/benchmark-datasets.ts";
import { InlineCodeText } from "../InlineCodeText.tsx";

const VEL_VB = { w: 760, h: 320 } as const;
const VEL_PLOT = { left: 60, right: 716, top: 40, bottom: 252 } as const;
const VEL_Y_TICKS = [0, 10, 20, 30, 40, 45] as const;

type CalloutPlacement = {
  readonly dx: number;
  readonly dy: number;
  readonly anchor: "start" | "middle" | "end";
};

const CALLOUT_OFFSETS: Record<number, CalloutPlacement> = {
  25: { dx: 10, dy: 20, anchor: "start" }, // v1.2 live
  37: { dx: -10, dy: -16, anchor: "end" }, // Peak +10/hr
  71: { dx: -10, dy: -14, anchor: "end" }, // +7 in 58m
  79: { dx: -4, dy: -16, anchor: "end" }, // 43/179 · 24.0%
};

/** Interactive cumulative sprint velocity curve + 4-cell field telemetry + candid takeaway. */
export function ProductionVelocityChart() {
  const [selectedSeq, setSelectedSeq] = useState<number>(79);

  const maxHours = PRODUCTION_VELOCITY_POINTS.at(-1)?.hours ?? 9.07;
  const maxY = 45;

  const projX = (hours: number) => mapLinear(hours, 0, maxHours, VEL_PLOT.left, VEL_PLOT.right);
  const projY = (done: number) => mapLinear(done, 0, maxY, VEL_PLOT.bottom, VEL_PLOT.top);

  const coords = PRODUCTION_VELOCITY_POINTS.map((pt) => ({
    pt,
    x: projX(pt.hours),
    y: projY(pt.done),
  }));

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");

  const first = coords[0];
  const last = coords.at(-1);
  const areaPath =
    first && last
      ? `${linePath} L ${last.x.toFixed(1)} ${VEL_PLOT.bottom.toFixed(1)} L ${first.x.toFixed(1)} ${VEL_PLOT.bottom.toFixed(1)} Z`
      : "";

  const selected =
    PRODUCTION_VELOCITY_POINTS.find((pt) => pt.seq === selectedSeq) ??
    PRODUCTION_VELOCITY_POINTS.at(-1);

  function onNodeKeyDown(event: KeyboardEvent<SVGGElement>, seq: number) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setSelectedSeq(seq);
    }
  }

  return (
    <div className="bench-velocity-stack">
      <article className="bench-panel glass-panel" aria-labelledby="velocity-chart-title">
        <div className="bench-panel__head">
          <div>
            <p className="eyebrow mono">
              Live Production Day · 14-Hour Window (06:38 → 15:42 Sprint)
            </p>
            <h3 id="velocity-chart-title" className="bench-panel__title">
              Sustained linear throughput across clean-session resets.
            </h3>
          </div>
          <span className="chip chip--molten mono tabular">~4.8 reviewed stories/hr sustained</span>
        </div>

        <div className="bench-svg-frame">
          <svg
            className="bench-svg"
            viewBox={`0 0 ${VEL_VB.w} ${VEL_VB.h}`}
            role="img"
            aria-label="Cumulative Wave 1 story completions from 06:38 to 15:42 reaching 43 of 179 stories"
          >
            <defs>
              <linearGradient id="velocity-area-grad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal Y gridlines */}
            {VEL_Y_TICKS.map((tick) => {
              const y = projY(tick);
              return (
                <g key={tick}>
                  <line
                    x1={VEL_PLOT.left}
                    y1={y}
                    x2={VEL_PLOT.right}
                    y2={y}
                    className={tick === 0 ? "bench-axis-line" : "bench-grid-line"}
                  />
                  <text
                    x={VEL_PLOT.left - 12}
                    y={y + 4}
                    textAnchor="end"
                    className="bench-tick mono tabular"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {/* Vertical gridlines and non-crowded time ticks */}
            {coords.map(({ pt, x }) => {
              const showTick = pt.seq !== 19; // 07:05 is 27 min after 06:38; kept interactive on plot + strip
              return (
                <g key={pt.seq}>
                  <line
                    x1={x}
                    y1={VEL_PLOT.top}
                    x2={x}
                    y2={VEL_PLOT.bottom}
                    className="bench-grid-line"
                  />
                  {showTick ? (
                    <text
                      x={x}
                      y={VEL_PLOT.bottom + 20}
                      textAnchor="middle"
                      className="bench-tick mono tabular"
                    >
                      {pt.time}
                    </text>
                  ) : null}
                </g>
              );
            })}

            {/* Axis titles */}
            <text
              x={(VEL_PLOT.left + VEL_PLOT.right) / 2}
              y={VEL_VB.h - 10}
              textAnchor="middle"
              className="bench-axis-title mono"
            >
              Ledger Snapshot Time (Europe/Bucharest · seq 9 → seq 79)
            </text>
            <text
              x={18}
              y={(VEL_PLOT.top + VEL_PLOT.bottom) / 2}
              textAnchor="middle"
              transform={`rotate(-90 18 ${(VEL_PLOT.top + VEL_PLOT.bottom) / 2})`}
              className="bench-axis-title mono"
            >
              Stories Closed
            </text>

            {/* Thermal amber area fill */}
            {areaPath ? <path d={areaPath} fill="url(#velocity-area-grad)" /> : null}

            {/* Linear sustained reference line (~4.8 stories/hr) */}
            {first && last ? (
              <g>
                <line
                  x1={first.x}
                  y1={first.y}
                  x2={last.x}
                  y2={last.y}
                  className="bench-linear-ref"
                />
                <line
                  x1={VEL_PLOT.right - 266}
                  y1={VEL_PLOT.bottom - 22}
                  x2={VEL_PLOT.right - 242}
                  y2={VEL_PLOT.bottom - 22}
                  className="bench-linear-ref"
                />
                <text x={VEL_PLOT.right - 234} y={VEL_PLOT.bottom - 18} className="bench-tick mono">
                  Linear ref (~4.8 stories/hr sustained)
                </text>
              </g>
            ) : null}

            {/* Actual cumulative throughput curve */}
            <path d={linePath} className="bench-series-line bench-series-line--p50" />

            {/* Interactive snapshot checkpoints */}
            <g role="listbox" aria-label="Production sprint snapshot checkpoints">
              {coords.map(({ pt, x, y }) => {
                const isSelected = selected?.seq === pt.seq;
                const placement = CALLOUT_OFFSETS[pt.seq];
                return (
                  <g
                    key={pt.seq}
                    role="option"
                    tabIndex={0}
                    aria-label={`${pt.time}, snapshot seq ${pt.seq}: ${pt.done} stories closed (${pt.delta > 0 ? `+${pt.delta} since prior checkpoint` : "sprint start"})`}
                    aria-selected={isSelected}
                    className={`bench-node ${isSelected ? "bench-node--selected" : ""}`}
                    onClick={() => setSelectedSeq(pt.seq)}
                    onMouseEnter={() => setSelectedSeq(pt.seq)}
                    onFocus={() => setSelectedSeq(pt.seq)}
                    onKeyDown={(e) => onNodeKeyDown(e, pt.seq)}
                  >
                    <circle cx={x} cy={y} r={14} className="bench-node__hit" />
                    {isSelected ? (
                      <circle
                        cx={x}
                        cy={y}
                        r={11}
                        className="bench-node__halo bench-node__halo--accent"
                      />
                    ) : null}
                    <circle
                      cx={x}
                      cy={y}
                      r={isSelected ? 6.5 : 5}
                      className="bench-node__fill bench-node__fill--leader"
                    />
                    {pt.callout && placement ? (
                      <text
                        x={x + placement.dx}
                        y={y + placement.dy}
                        textAnchor={placement.anchor}
                        className="bench-point-label bench-point-label--strong mono tabular"
                      >
                        {pt.callout}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>

        {/* Accessible snapshot checkpoint strip */}
        <fieldset className="bench-chip-row">
          <legend className="sr-only">Select sprint snapshot checkpoint</legend>
          {PRODUCTION_VELOCITY_POINTS.map((pt) => {
            const active = selected?.seq === pt.seq;
            return (
              <button
                key={pt.seq}
                type="button"
                className={`bench-point-chip mono tabular ${active ? "bench-point-chip--active" : ""}`}
                aria-pressed={active}
                onClick={() => setSelectedSeq(pt.seq)}
              >
                <span>{pt.time}</span>
                <span className="bench-chip-count">{pt.done}</span>
              </button>
            );
          })}
        </fieldset>

        {/* Pinned snapshot readout */}
        {selected ? (
          <div className="bench-inspector bench-inspector--compact" aria-live="polite">
            <div className="bench-inspector__top">
              <div>
                <h4 className="bench-inspector__title mono tabular">
                  {selected.time} · seq {selected.seq} · {selected.done} / 179 stories closed
                </h4>
                <p className="bench-inspector__summary">
                  <InlineCodeText text={selected.note} />
                </p>
              </div>
              <span className="chip chip--accent mono tabular">
                {selected.delta > 0 ? `+${selected.delta} stories` : "179 seeded"}
              </span>
            </div>
          </div>
        ) : null}
      </article>

      {/* 4-Cell Honest Field Telemetry Strip */}
      <dl className="bench-telemetry glass-panel" aria-label="Verified production field telemetry">
        {FIELD_TELEMETRY_METRICS.map((metric) => (
          <div key={metric.id} className="bench-telemetry__cell">
            <dt className="mono">{metric.label}</dt>
            <dd className={`tabular ${metric.accent ? "bench-telemetry__val--accent" : ""}`}>
              {metric.value}
            </dd>
            <p className="bench-telemetry__detail">{metric.detail}</p>
          </div>
        ))}
      </dl>

      {/* Candid Takeaway answering the exponential question directly */}
      <aside className="bench-takeaway glass-panel" aria-label="Candid engineering takeaway">
        <span className="eyebrow mono">Candid Takeaway · Exponential vs. Sustained Linear</span>
        <blockquote className="bench-takeaway__quote">{CANDID_TAKEAWAY}</blockquote>
      </aside>
    </div>
  );
}
