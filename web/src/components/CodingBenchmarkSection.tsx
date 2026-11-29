/**
 * Part 2 of Benchmarks (`#benchmarks-coding`): End-to-End Rust Coding & Verification (`cargo test`).
 * Presents 30 real code-editing runs across 3 models (DeepSeek v4.1 Flash, Qwen 4 Max,
 * Gemini 4 Neon Medium), independently verified via `cargo test`, `cargo clippy -- -D warnings`,
 * a hidden post-run specification test, and regression-test presence in `git diff`.
 */

import { useState } from "react";
import {
  BENCHMARK_REPORT_URL,
  computeParetoFrontier,
  linearBarPercent,
  niceAxisMax,
  type ParetoPoint,
} from "../lib/benchmark-data.ts";
import {
  CODING_DATASETS,
  CODING_SCENARIOS,
  type CodingModelId,
  DEFAULT_CODING_MODEL_ID,
  getCodingDataset,
} from "../lib/coding-benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";

const VB_W = 680;
const VB_H = 300;
const PAD = { top: 22, right: 28, bottom: 46, left: 60 } as const;
const PLOT_W = VB_W - PAD.left - PAD.right;
const PLOT_H = VB_H - PAD.top - PAD.bottom;

function formatTokTick(val: number): string {
  if (val === 0) return "0";
  const k = val / 1000;
  return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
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

/** Renders the dedicated End-to-End Rust Coding & Verification benchmark section. */
export function CodingBenchmarkSection() {
  const [modelId, setModelId] = useState<CodingModelId>(DEFAULT_CODING_MODEL_ID);
  const active = getCodingDataset(modelId);
  const maxTokens = Math.max(...active.bars.map((b) => b.tokens));

  const points = active.paretoPoints;
  const frontier = computeParetoFrontier(points);
  const frontierIds = new Set(frontier.map((p) => p.id));
  const maxX = niceAxisMax(Math.max(...points.map((p) => p.tokens)));
  const maxY = niceAxisMax(Math.max(...points.map((p) => p.wallSeconds)));
  const sx = (tok: number) => PAD.left + (tok / maxX) * PLOT_W;
  const sy = (sec: number) => PAD.top + PLOT_H - (sec / maxY) * PLOT_H;
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxX * t));
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxY * t));
  const frontierPath = buildFrontierPath(frontier, sx, sy);

  return (
    <div id="benchmarks-coding" className="bench-part">
      <header className="bench-part__header">
        <p className="eyebrow mono">Part 2 · End-to-end coding &amp; verification</p>
        <h3 className="bench-part__heading">Fixing real Rust bugs end to end</h3>
        <p className="bench-part__lead">
          Read-only resume only measures orientation. Across 30 real code-editing runs on the same
          three models, agents edited Rust source code, added regression tests, and ran{" "}
          <code className="mono">cargo test</code> — then passed an independent post-run gate (
          <code className="mono">cargo clippy -D warnings</code> + hidden specification test).
          Engram v1.4 cut median prompt tokens by 50%–54% vs starting from scratch (9/10 pass vs
          7/10 scratch and 10/10 handoff).
        </p>
      </header>

      <div className="bench-stack">
        {/* 1. Coding bar chart + Pareto frontier */}
        <article className="bench-card glass-panel" aria-labelledby="bench-coding-bars-title">
          <div className="bench-card__head">
            <div>
              <h4 id="bench-coding-bars-title" className="bench-card__title">
                Median prompt tokens to ship a verified fix
              </h4>
              <p className="bench-card__sub mono">{active.subtitle}</p>
            </div>

            <div className="bench-tabs" role="tablist" aria-label="Select coding benchmark model">
              {CODING_DATASETS.map((ds) => {
                const isSelected = ds.id === active.id;
                return (
                  <button
                    key={ds.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`bench-tab mono ${isSelected ? "bench-tab--active" : ""}`}
                    onClick={() => setModelId(ds.id)}
                  >
                    {ds.tabLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <ol className="bench-bars" aria-label="Median prompt tokens for end-to-end coding">
            {active.bars.map((bar) => {
              const pct = linearBarPercent(bar.tokens, maxTokens);
              const formattedTokens = formatNumber(bar.tokens);
              const isEngram = bar.kind === "engram-latest";
              return (
                <li
                  key={`${active.id}-${bar.id}`}
                  className={`bench-bar-row ${isEngram ? "bench-bar-row--engram" : ""}`}
                >
                  <div className="bench-bar-row__meta">
                    <span className="bench-bar-row__label">{bar.label}</span>
                    <span className="bench-bar-row__value bench-bar-row__value--mobile mono tabular">
                      {formattedTokens}
                    </span>
                  </div>
                  <div className="bench-bar-row__plot">
                    <div className="bench-bar-track" aria-hidden="true">
                      <span
                        className={`bench-bar-fill ${
                          isEngram ? "bench-bar-fill--engram" : "bench-bar-fill--neutral"
                        }`}
                        style={{ width: `${pct.toFixed(2)}%` }}
                      />
                    </div>
                    <span
                      className="bench-bar-row__value bench-bar-row__value--desktop mono tabular"
                      style={{ left: `calc((100% - 5.5rem) * ${(pct / 100).toFixed(5)})` }}
                    >
                      {formattedTokens}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="bench-axis mono tabular" aria-hidden="true">
            <span>0</span>
            <span>{formatNumber(maxTokens)} tokens</span>
          </div>

          <p className="bench-time-line">{active.medianTimeSummary}</p>

          {/* Compact 0-based linear Pareto scatter for the selected coding model */}
          <div className="pareto-svg-wrap">
            <svg
              className="pareto-svg"
              viewBox={`0 0 ${VB_W} ${VB_H}`}
              role="img"
              aria-label="Coding Pareto scatter plot of median prompt tokens versus wall time"
            >
              {yTicks.map((val) => {
                const y = sy(val);
                return (
                  <g key={`cy-${val}`}>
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
                  <g key={`cx-${val}`}>
                    <line
                      x1={x}
                      x2={x}
                      y1={PAD.top}
                      y2={PAD.top + PLOT_H}
                      className={val === 0 ? "pareto-axis-line" : "pareto-grid-line"}
                    />
                    <text
                      x={x}
                      y={PAD.top + PLOT_H + 18}
                      textAnchor="middle"
                      className="pareto-tick"
                    >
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
                Median prompt tokens (0-based linear, edit + test loop included)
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
              {points.map((pt) => {
                const cx = sx(pt.tokens);
                const cy = sy(pt.wallSeconds);
                const isFrontier = frontierIds.has(pt.id);
                const pos = pt.labelPos ?? "tr";
                const labelRight = pos === "tr" || pos === "br";
                const labelBelow = pos === "br" || pos === "bl" || cy < PAD.top + 18;
                return (
                  <g key={pt.id} className="pareto-point">
                    <title>{`${pt.label}: ${formatNumber(pt.tokens)} tok, ${pt.wallSeconds}s (${pt.passText})`}</title>
                    {pt.arm === "engram-v14" ? (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isFrontier ? 6.5 : 5.5}
                        className="pareto-dot--engram"
                      />
                    ) : pt.arm === "handoff" ? (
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
                      x={labelRight ? cx + 10 : cx - 10}
                      y={labelBelow ? cy + 16 : cy - 10}
                      textAnchor={labelRight ? "start" : "end"}
                      className={`pareto-point-label ${
                        pt.arm === "engram-v14" ? "pareto-point-label--engram" : ""
                      }`}
                    >
                      {pt.shortLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          <p className="bench-caption mono">{active.paretoCaption}</p>

          <details className="bench-details">
            <summary className="bench-details__summary">How coding verification worked</summary>
            <ul className="bench-details__list">
              {active.methodologyBullets.map((bullet) => (
                <li key={bullet}>{bullet}</li>
              ))}
              <li>
                Full per-run coding logs and diffs:{" "}
                <a
                  href={BENCHMARK_REPORT_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="bench-report-link"
                >
                  benchmark report (Section 10)
                </a>
                .
              </li>
            </ul>
          </details>
        </article>

        {/* 2. The 2 real Rust coding bugs tested */}
        <article className="bench-card glass-panel" aria-labelledby="bench-coding-tasks-title">
          <div>
            <h4 id="bench-coding-tasks-title" className="bench-card__title">
              What the coding agents had to fix
            </h4>
            <p className="bench-card__sub mono">
              Every run required real Rust edits, a new #[test], cargo test pass, clippy -D warnings
              pass, and a post-run hidden specification test
            </p>
          </div>
          <div className="bench-scenarios bench-scenarios--two">
            {CODING_SCENARIOS.map((sc, idx) => (
              <div key={sc.id} className="bench-scenario">
                <p className="bench-scenario__title">
                  <span className="bench-scenario__num mono">0{idx + 1}</span>
                  <span>{sc.name}</span>
                </p>
                <p className="bench-scenario__body">{sc.requirement}</p>
              </div>
            ))}
          </div>
        </article>

        {/* 3. All 3 models summary table for End-to-End Coding */}
        <article className="bench-card glass-panel" aria-labelledby="bench-coding-table-title">
          <h4 id="bench-coding-table-title" className="bench-card__title">
            End-to-end Rust coding across all three models (30 runs)
          </h4>
          <div className="bench-table-scroll">
            <table className="bench-table bench-table--history">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col" className="bench-table__num">
                    Engram v1.4
                  </th>
                  <th scope="col" className="bench-table__num">
                    Handoff
                  </th>
                  <th scope="col" className="bench-table__num">
                    Scratch
                  </th>
                  <th scope="col" className="bench-table__num">
                    Engram pass · time
                  </th>
                  <th scope="col" className="bench-table__num">
                    Handoff · Scratch pass
                  </th>
                </tr>
              </thead>
              <tbody>
                {CODING_DATASETS.map((ds) => {
                  const isSelected = ds.id === active.id;
                  return (
                    <tr
                      key={ds.id}
                      className={`bench-history-row ${isSelected ? "bench-history-row--active" : ""}`}
                    >
                      <td>
                        <button
                          type="button"
                          className="bench-row-btn"
                          onClick={() => setModelId(ds.id)}
                          aria-pressed={isSelected}
                        >
                          <span className="bench-row-btn__main">{ds.modelLabel}</span>
                          <span className="bench-row-btn__sub mono">{ds.harnessNote}</span>
                        </button>
                      </td>
                      <td className="bench-table__num bench-table__engram mono tabular">
                        {formatNumber(ds.engramTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(ds.handoffTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(ds.scratchTokens)}
                        {ds.scratchTokensNote ? "*" : ""}
                      </td>
                      <td className="bench-table__num mono tabular">{ds.engramPassText}</td>
                      <td className="bench-table__num mono tabular">
                        {`${ds.handoffPassText.split(" · ")[0]} · ${ds.scratchPassText.split(" · ")[0]}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="bench-caption mono">
            Aggregate pass across all 30 coding runs: Written handoff 10/10 (0 timeouts), Engram
            v1.4 9/10 (1 timeout on Qwen 4 UTF-8), Start from scratch 7/10 (3 timeouts). *Neon
            Medium Scratch timed out on UTF-8 truncation before reporting final tokens, so 310,921
            reflects its single passing SQLite filter run.
          </p>
        </article>
      </div>
    </div>
  );
}
