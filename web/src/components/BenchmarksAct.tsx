/**
 * Benchmarks section (`id="benchmarks"`):
 * 1. Opening summary of the 27-run resume comparison.
 * 2. Single 0-based linear horizontal bar chart of median prompt tokens per session.
 * 3. Collapsible methodology panel ("How we measured this").
 * 4. Compact indexing timing table ("How long does indexing take?").
 * 5. Discrete live project activity footer fed strictly from `/api/overview`.
 */

import type { OverviewPayload } from "../../server/types.ts";
import {
  BENCHMARK_REPORT_URL,
  INDEXING_CAPTION,
  INDEXING_ROWS,
  linearBarPercent,
  MEDIAN_TIME_SUMMARY,
  RESUME_SESSION_BARS,
} from "../lib/benchmark-data.ts";
import { formatBucharestTime, formatNumber } from "../lib/format.ts";

type BenchmarksActProps = {
  readonly overview: OverviewPayload | null;
};

/** Renders the Benchmarks section with measured resume and indexing results. */
export function BenchmarksAct({ overview }: BenchmarksActProps) {
  const maxTokens = Math.max(...RESUME_SESSION_BARS.map((bar) => bar.tokens));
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
          Across 27 runs on one Rust monorepo, Engram used 89% fewer prompt tokens than starting
          from scratch. A freshly written handoff used the fewest tokens and was the fastest way to
          resume.
        </p>
      </header>

      <div className="bench-stack">
        {/* Primary Comparison: single 0-based linear horizontal bar chart */}
        <article className="bench-card glass-panel" aria-labelledby="bench-tokens-title">
          <h3 id="bench-tokens-title" className="bench-card__title">
            Median prompt tokens per session
          </h3>

          <ol className="bench-bars" aria-label="Median prompt tokens per session">
            {RESUME_SESSION_BARS.map((bar) => {
              const pct = linearBarPercent(bar.tokens, maxTokens);
              const formattedTokens = formatNumber(bar.tokens);
              return (
                <li
                  key={bar.id}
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

          <p className="bench-time-line">{MEDIAN_TIME_SUMMARY}</p>

          <details className="bench-details">
            <summary className="bench-details__summary">How we measured this</summary>
            <ul className="bench-details__list">
              <li>
                Single 40-crate Rust monorepo and single model (
                <code className="mono">deepseek-v4.1-flash-1017</code>). The experiment used Engram
                v1.0.
              </li>
              <li>3 distinct tasks × 3 methods × 3 repeats = 27 runs.</li>
              <li>
                Literal pass score: Engram 7/9, fresh written handoff 6/9, start from scratch 5/9.
                The written handoff answered 9/9 correctly semantically. Two no-memory runs hit the
                90 s timeout.
              </li>
              <li>
                Full methodology, token definitions, and per-run tables:{" "}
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

        {/* Secondary Measurement: compact indexing table */}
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

        {/* Discrete live project activity line fed strictly from /api/overview */}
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
