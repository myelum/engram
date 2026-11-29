/**
 * Benchmarks section (`id="benchmarks"`):
 * 1. Opening summary of the 105-run identical-task ablation across 3 models.
 * 2. Strict 0-based linear horizontal bar chart across all 5 methods (with historical v1.0 tab).
 * 3. Strict 0-based linear Pareto efficiency frontier chart + all-model v1.0->v1.4 trajectories.
 * 4. Plain-English generalized requirements for each benchmark scenario (no T1/T2/T3 codes).
 * 5. Apples-to-apples identical-task progression table (Qwen 4 Max, DeepSeek, Neon Medium).
 * 6. Compact indexing timing table ("How long does indexing take?").
 * 7. Discrete live project activity footer fed strictly from `/api/overview`.
 */

import { useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import {
  BENCHMARK_DATASETS,
  BENCHMARK_REPORT_URL,
  type BenchmarkDatasetId,
  DEFAULT_DATASET_ID,
  getDataset,
  IDENTICAL_TASK_ROWS,
  INDEXING_CAPTION,
  INDEXING_ROWS,
  linearBarPercent,
} from "../lib/benchmark-data.ts";
import { formatBucharestTime, formatNumber } from "../lib/format.ts";
import { CodingBenchmarkSection } from "./CodingBenchmarkSection.tsx";
import { ParetoFrontierChart } from "./ParetoFrontierChart.tsx";

type BenchmarksActProps = {
  readonly overview: OverviewPayload | null;
};

/** Renders the Benchmarks section with 105-run identical-task ablation, Pareto frontier, and indexing timings. */
export function BenchmarksAct({ overview }: BenchmarksActProps) {
  const [selectedId, setSelectedId] = useState<BenchmarkDatasetId>(DEFAULT_DATASET_ID);
  const active = getDataset(selectedId);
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
          Resuming and shipping work with Engram
        </h2>
        <p className="bench-lead">
          Two separate benchmark suites on one 40-crate Rust monorepo across three models: 105
          read-only resume runs comparing v1.0 (<code className="mono">boot</code>), v1.3 (
          <code className="mono">resume</code>), and v1.4 (<code className="mono">brief</code>),
          followed by 30 end-to-end Rust coding runs independently verified with{" "}
          <code className="mono">cargo test</code>, <code className="mono">clippy</code>, and hidden
          specification tests.
        </p>
      </header>

      <div className="bench-part__header bench-part__header--first">
        <p className="eyebrow mono">Part 1 · Read-only resume &amp; orientation (105 runs)</p>
        <p className="bench-part__lead">
          Read-only tasks only (no code edits): agents check file drift, verify whether prior tests
          are stale, locate target code, and return the crate&apos;s scoped rule. Moving from v1.0
          to v1.4 cut median prompt tokens by 87% on Qwen 4 Max, 75% on DeepSeek v4.1 Flash, and 35%
          on Gemini 4 Neon Medium. On static tasks with no drift, a fresh written handoff can still
          be cheaper (preserved in the v1.0 static baseline tab).
        </p>
      </div>

      <div className="bench-stack">
        {/* 1. Primary Comparison: single 0-based linear horizontal bar chart across all 5 methods */}
        <article className="bench-card glass-panel" aria-labelledby="bench-tokens-title">
          <div className="bench-card__head">
            <div>
              <h3 id="bench-tokens-title" className="bench-card__title">
                Median prompt tokens per session (read-only resume)
              </h3>
              <p className="bench-card__sub mono">{active.subtitle}</p>
            </div>

            <div className="bench-tabs" role="tablist" aria-label="Select benchmark dataset">
              {BENCHMARK_DATASETS.map((ds) => {
                const isSelected = ds.id === active.id;
                return (
                  <button
                    key={ds.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`bench-tab mono ${isSelected ? "bench-tab--active" : ""}`}
                    onClick={() => setSelectedId(ds.id)}
                  >
                    {ds.tabLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <ol className="bench-bars" aria-label="Median prompt tokens per session">
            {active.bars.map((bar) => {
              const pct = linearBarPercent(bar.tokens, maxTokens);
              const formattedTokens = formatNumber(bar.tokens);
              const isLatest = bar.kind === "engram-latest";
              const fillClass =
                bar.kind === "engram-latest"
                  ? "bench-bar-fill--engram"
                  : bar.kind === "engram-prior"
                    ? "bench-bar-fill--prior"
                    : "bench-bar-fill--neutral";

              return (
                <li
                  key={`${active.id}-${bar.id}`}
                  className={`bench-bar-row ${isLatest ? "bench-bar-row--engram" : ""}`}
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
                        className={`bench-bar-fill ${fillClass}`}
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
                Full methodology, per-scenario medians, and complete 105-run ablation logs:{" "}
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
        <ParetoFrontierChart dataset={active} />

        {/* 3. Plain-English generalized requirements for each tested scenario */}
        <article className="bench-card glass-panel" aria-labelledby="bench-scenarios-title">
          <div>
            <h3 id="bench-scenarios-title" className="bench-card__title">
              {active.isIdenticalSuite
                ? "What each identical scenario asked"
                : "What the historical v1.0 static scenarios asked"}
            </h3>
            <p className="bench-card__sub mono">
              Generalized prompts given identically to all compared methods (read-only, JSON answer,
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

        {/* 4. Strict apples-to-apples identical-task progression table across all 3 models */}
        <article className="bench-card glass-panel" aria-labelledby="bench-history-title">
          <h3 id="bench-history-title" className="bench-card__title">
            Identical-task read-only progression: v1.0 → v1.3 → v1.4
          </h3>

          <div className="bench-table-scroll">
            <table className="bench-table bench-table--history">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col" className="bench-table__num">
                    Scratch
                  </th>
                  <th scope="col" className="bench-table__num">
                    Handoff
                  </th>
                  <th scope="col" className="bench-table__num">
                    v1.0 boot
                  </th>
                  <th scope="col" className="bench-table__num">
                    v1.3 resume
                  </th>
                  <th scope="col" className="bench-table__num">
                    v1.4 brief
                  </th>
                  <th scope="col" className="bench-table__num">
                    v1.0 → v1.4
                  </th>
                </tr>
              </thead>
              <tbody>
                {IDENTICAL_TASK_ROWS.map((row) => {
                  const isSelected = row.id === active.id;
                  return (
                    <tr
                      key={row.id}
                      className={`bench-history-row ${isSelected ? "bench-history-row--active" : ""}`}
                    >
                      <td>
                        <button
                          type="button"
                          className="bench-row-btn"
                          onClick={() => setSelectedId(row.id)}
                          aria-pressed={isSelected}
                        >
                          <span className="bench-row-btn__main">{row.modelLabel}</span>
                          <span className="bench-row-btn__sub mono">
                            {row.harnessNote} · {row.v14PassAndTime}
                          </span>
                        </button>
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(row.scratchTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(row.handoffTokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(row.v10Tokens)}
                      </td>
                      <td className="bench-table__num mono tabular">
                        {formatNumber(row.v13Tokens)}
                      </td>
                      <td className="bench-table__num bench-table__engram mono tabular">
                        {formatNumber(row.v14Tokens)}
                      </td>
                      <td className="bench-table__num mono tabular">{row.v10ToV14Delta}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="bench-caption mono">
            Every row ran the exact same 3 drift + scoped-rule scenarios, 10 seeded invariants, and
            Engram 1.4.0 binary (0f55958, 105 total runs). Gemini 4 Neon Medium ran via agy (~19k
            base system prompt per turn). Select any row to inspect its charts above, or open the
            v1.0 static baseline tab for the original 2026-11-28 static-orientation experiment.
          </p>
        </article>

        {/* Part 2: End-to-End Rust Coding & Verification (30 runs across 3 models) */}
        <CodingBenchmarkSection />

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
