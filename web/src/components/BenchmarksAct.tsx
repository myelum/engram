/**
 * Benchmarks section (`id="benchmarks"`):
 * 1. Opening summary of v1.4 multi-model results and candid scope note.
 * 2. Single 0-based linear horizontal bar chart with release selector (v1.4, v1.3, v1.0).
 * 3. Strict 0-based linear Pareto efficiency frontier chart (tokens vs. wall time).
 * 4. Plain-English generalized requirements for each benchmark scenario (no T1/T2/T3 codes).
 * 5. Always-visible release progression table from v1.0 through v1.4 across models.
 * 6. Compact indexing timing table ("How long does indexing take?").
 * 7. Discrete live project activity footer fed strictly from `/api/overview`.
 */

import { useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import {
  BENCHMARK_EXPERIMENTS,
  BENCHMARK_REPORT_URL,
  type BenchmarkReleaseId,
  DEFAULT_EXPERIMENT_ID,
  getExperiment,
  INDEXING_CAPTION,
  INDEXING_ROWS,
  linearBarPercent,
} from "../lib/benchmark-data.ts";
import { formatBucharestTime, formatNumber } from "../lib/format.ts";
import { ParetoFrontierChart } from "./ParetoFrontierChart.tsx";

type BenchmarksActProps = {
  readonly overview: OverviewPayload | null;
};

/** Renders the Benchmarks section with v1.0–v1.4 history, Pareto frontier, scenarios, and indexing timings. */
export function BenchmarksAct({ overview }: BenchmarksActProps) {
  const [selectedId, setSelectedId] = useState<BenchmarkReleaseId>(DEFAULT_EXPERIMENT_ID);
  const active = getExperiment(selectedId);
  const maxTokens = Math.max(...active.bars.map((bar) => bar.tokens));
  const updatedAt = overview ? (overview.latestSnapshotAt ?? overview.serverTime) : null;

  return (
    <section
      id="benchmarks"
      className="act-section act-benchmarks"
      aria-labelledby="benchmarks-heading"
    >
      <header className="bench-header">
        <p className="eyebrow mono">Benchmarks</p>
        <h2 id="benchmarks-heading" className="act-heading">
          Resuming work with Engram
        </h2>
        <p className="bench-lead">
          Across 63 scoped-brief runs on one Rust monorepo with three models, Engram 1.4 (
          <code className="mono">engram brief</code>) cut median prompt tokens by 68% on Qwen 4 Max,
          52% on DeepSeek v4.1 Flash, and 36% on Gemini 4 Neon Medium compared to starting from
          scratch, while passing 100% of runs. When no freshness or rule check is required, a
          freshly written handoff can still be cheaper, as seen in the v1.0 baseline below.
        </p>
      </header>

      <div className="bench-stack">
        {/* 1. Primary Comparison: single 0-based linear horizontal bar chart with release selector */}
        <article className="bench-card glass-panel" aria-labelledby="bench-tokens-title">
          <div className="bench-card__head">
            <div>
              <h3 id="bench-tokens-title" className="bench-card__title">
                Median prompt tokens per session
              </h3>
              <p className="bench-card__sub mono">
                {active.release} ({active.command}) · {active.model} · {active.runsCount} runs ·{" "}
                {active.commit}
              </p>
            </div>

            <div className="bench-tabs" role="tablist" aria-label="Select benchmark release">
              {BENCHMARK_EXPERIMENTS.map((exp) => {
                const isSelected = exp.id === active.id;
                return (
                  <button
                    key={exp.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`bench-tab mono ${isSelected ? "bench-tab--active" : ""}`}
                    onClick={() => setSelectedId(exp.id)}
                  >
                    {exp.tabLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <ol className="bench-bars" aria-label="Median prompt tokens per session">
            {active.bars.map((bar) => {
              const pct = linearBarPercent(bar.tokens, maxTokens);
              const formattedTokens = formatNumber(bar.tokens);
              return (
                <li
                  key={`${active.id}-${bar.id}`}
                  className={`bench-bar-row ${bar.isEngram ? "bench-bar-row--engram" : ""}`}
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
                          bar.isEngram ? "bench-bar-fill--engram" : "bench-bar-fill--neutral"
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

          <details className="bench-details">
            <summary className="bench-details__summary">How we measured this</summary>
            <ul className="bench-details__list">
              {active.methodologyBullets.map((bullet) => (
                <li key={bullet}>{bullet}</li>
              ))}
              <li>
                Full methodology, per-task medians, and complete v1.0–v1.4 logs:{" "}
                <a
                  href={BENCHMARK_REPORT_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="bench-report-link"
                >
                  original benchmark report
                </a>
                .
              </li>
            </ul>
          </details>
        </article>

        {/* 2. Strict 0-based linear Pareto efficiency frontier */}
        <ParetoFrontierChart experiment={active} />

        {/* 3. Plain-English generalized requirements for each tested scenario */}
        <article className="bench-card glass-panel" aria-labelledby="bench-scenarios-title">
          <div>
            <h3 id="bench-scenarios-title" className="bench-card__title">
              What each scenario asked ({active.release})
            </h3>
            <p className="bench-card__sub mono">
              Generalized prompts given identically to all three methods (read-only, JSON answer,
              120 s limit)
            </p>
          </div>

          <div className="bench-scenarios">
            {active.scenarios.map((sc, idx) => (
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

        {/* 4. Full release progression table (v1.0 -> v1.3 -> v1.4 across models) */}
        <article className="bench-card glass-panel" aria-labelledby="bench-history-title">
          <h3 id="bench-history-title" className="bench-card__title">
            Progression from v1.0 to v1.4
          </h3>

          <div className="bench-table-scroll">
            <table className="bench-table bench-table--history">
              <thead>
                <tr>
                  <th scope="col">Release &amp; Model</th>
                  <th scope="col">Workflow tested</th>
                  <th scope="col" className="bench-table__num">
                    Engram
                  </th>
                  <th scope="col" className="bench-table__num">
                    Handoff
                  </th>
                  <th scope="col" className="bench-table__num">
                    Scratch
                  </th>
                  <th scope="col" className="bench-table__num">
                    Pass · Time
                  </th>
                </tr>
              </thead>
              <tbody>
                {BENCHMARK_EXPERIMENTS.map((exp) => {
                  const isSelected = exp.id === active.id;
                  return (
                    <tr
                      key={exp.id}
                      className={`bench-history-row ${isSelected ? "bench-history-row--active" : ""}`}
                    >
                      <td>
                        <button
                          type="button"
                          className="bench-row-btn"
                          onClick={() => setSelectedId(exp.id)}
                          aria-pressed={isSelected}
                        >
                          <span className="bench-row-btn__main">{exp.tabLabel}</span>
                          <span className="bench-row-btn__sub mono">
                            {exp.command} · {exp.runsCount} runs
                          </span>
                        </button>
                      </td>
                      <td className="bench-table__scope">{exp.scopeNote}</td>
                      <td className="bench-table__num bench-table__engram mono tabular">
                        {formatNumber(exp.engramTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(exp.handoffTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(exp.scratchTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">{exp.engramPassAndTime}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="bench-caption mono">
            Each version tested the workflow shipped in that release (static orientation in v1.0,
            live file drift in v1.3, drift + path-scoped domain rules in v1.4). Gemini 4 Neon Medium
            ran via agy (~19k system prompt per turn). Select any row to inspect its charts above.
          </p>
        </article>

        {/* 5. Secondary Measurement: compact indexing table */}
        <article className="bench-card glass-panel" aria-labelledby="bench-index-title">
          <h3 id="bench-index-title" className="bench-card__title">
            How long does indexing take?
          </h3>

          <table className="bench-table">
            <thead>
              <tr>
                <th scope="col">Operation</th>
                <th scope="col" className="bench-table__num">
                  Time
                </th>
              </tr>
            </thead>
            <tbody>
              {INDEXING_ROWS.map((row) => (
                <tr key={row.id}>
                  <td>{row.operation}</td>
                  <td className="bench-table__num mono tabular">{row.time}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <p className="bench-caption mono">{INDEXING_CAPTION}</p>
        </article>

        {/* 6. Discrete live project activity line fed strictly from /api/overview */}
        {overview && updatedAt !== null ? (
          <aside className="bench-live-line mono tabular" aria-label="Live project activity">
            <span className="bench-live-dot" aria-hidden="true" />
            <span className="bench-live-title">Live project activity</span>
            <span aria-hidden="true">·</span>
            <span>
              {formatNumber(overview.totals.done)} of {formatNumber(overview.totals.stories)}{" "}
              stories complete
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatNumber(overview.totals.indexedFiles)} indexed files</span>
            <span aria-hidden="true">·</span>
            <span>Updated {formatBucharestTime(updatedAt)} EET</span>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
