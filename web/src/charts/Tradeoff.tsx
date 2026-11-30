/** Engram 1.5.0 tokens against wall time: suite switch, reading, legend, plot and table. */

import { useRef, useState } from "react";
import { useInView } from "../hooks/useInView.ts";
import { formatNumber } from "../lib/format.ts";
import {
  getReleaseSuite,
  RELEASE_ARM_NAMES,
  RELEASE_MODEL_NAMES,
  RELEASE_READINGS,
  RELEASE_SUITES,
  type ReleaseArm,
  type ReleaseSuiteId,
  releaseModelResults,
  releaseRunCount,
} from "../lib/release-benchmark-data.ts";
import { Glyph, ParetoPlot } from "./ParetoPlot.tsx";

const ARMS: readonly ReleaseArm[] = ["engram", "previous", "handoff", "scratch"];

function Legend() {
  return (
    <ul className="plot-legend">
      {ARMS.map((arm) => (
        <li key={arm}>
          <span className="swatch" data-arm={arm} aria-hidden="true" />
          {RELEASE_ARM_NAMES[arm]}
        </li>
      ))}
      {(["deepseek", "qwen"] as const).map((model) => (
        <li key={model}>
          <svg width="18" height="18" viewBox="-9 -9 18 18" aria-hidden="true">
            <Glyph model={model} />
          </svg>
          {RELEASE_MODEL_NAMES[model]}
        </li>
      ))}
      <li>
        <span className="frontier-key" aria-hidden="true" />
        Pareto frontier: nothing beats it on both
      </li>
    </ul>
  );
}

function PointsTable({ suite }: { readonly suite: ReleaseSuiteId }) {
  return (
    <details className="method">
      <summary>These points as a table</summary>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: keyboards must be able to scroll the table */}
      <section className="table-scroll" aria-label="Per-model results table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {["Model and arm", "Prompt tokens", "Wall time", "Passed"].map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {releaseModelResults(suite).map((row) => (
              <tr key={`${row.model}-${row.arm}`}>
                <th scope="row">
                  {RELEASE_ARM_NAMES[row.arm]}
                  <span>{RELEASE_MODEL_NAMES[row.model]}</span>
                </th>
                <td className="num" data-column="Prompt tokens">
                  {formatNumber(row.tokens)}
                </td>
                <td className="num" data-column="Wall time">
                  {row.wallSeconds.toFixed(1)} s
                </td>
                <td className="num" data-column="Passed">
                  {row.passed < row.runs ? "✕" : "✓"} {row.passed}/{row.runs}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </details>
  );
}

export function Tradeoff() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.2);
  const [id, setId] = useState<ReleaseSuiteId>("resume");

  return (
    <div ref={ref} className="exhibit pareto" data-seen={seen}>
      <div className="exhibit-head">
        <div>
          <h3>Engram 1.5.0: tokens against time</h3>
          <p className="note">
            Medians per model and arm from {releaseRunCount()} sandboxed runs. Lower and further
            left is better.
          </p>
        </div>
        <fieldset className="segmented">
          <legend className="sr-only">Suite</legend>
          {RELEASE_SUITES.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={option.id === id}
              onClick={() => setId(option.id)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>
      <p className="reading" role="status">
        {RELEASE_READINGS[id]}
      </p>
      <Legend />
      <figure className="chart plot">
        <ParetoPlot suite={id} />
        <figcaption className="note">
          {getReleaseSuite(id).caption} Shaded: at or below the median of the shown points on both
          axes. A dashed ring and ✕ mark an arm with failed runs.
        </figcaption>
      </figure>
      <PointsTable suite={id} />
    </div>
  );
}
