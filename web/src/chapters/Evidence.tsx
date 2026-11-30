/** Benchmarks: what Engram saves, where it does not win, and how it was measured. */

import { Latency, ResultsTable } from "../charts/Results.tsx";
import { TokenTiles } from "../charts/TokenTiles.tsx";
import { Tradeoff } from "../charts/Tradeoff.tsx";
import { Heading } from "../components/Heading.tsx";
import { BENCHMARK_DATASETS, BENCHMARK_REPORT_URL } from "../lib/benchmark-data.ts";
import { CODING_DATASETS, CODING_SCENARIOS } from "../lib/coding-benchmark-data.ts";

const LOSSES = [
  "On static tasks with a handoff note guaranteed fresh, prose was cheaper: 14,812 tokens against 25,060 for Engram v1.0.",
  "In coding runs, a written handoff passed 10 of 10. Engram passed 9 of 10, with one timeout on Qwen 4 Max. From scratch passed 7 of 10.",
  "Gemini 4 Neon totals include about 19,000 tokens of harness system prompt on every turn, so its savings look smaller.",
];

function Method() {
  return (
    <details className="method">
      <summary>How these were measured</summary>
      <div className="method-body">
        <h4>Coding tasks</h4>
        <ul>
          {CODING_SCENARIOS.map((scenario) => (
            <li key={scenario.id}>
              <strong>{scenario.name}.</strong> {scenario.requirement}
            </li>
          ))}
        </ul>
        {CODING_DATASETS.slice(0, 1).map((ds) => (
          <ul key={ds.id}>
            {ds.methodologyBullets.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ))}
        <h4>Read-only tasks</h4>
        <ul>
          {BENCHMARK_DATASETS[0]?.scenarios.map((scenario) => (
            <li key={scenario.id}>
              <strong>{scenario.name}.</strong> {scenario.requirement}
            </li>
          ))}
        </ul>
        {BENCHMARK_DATASETS.map((ds) => (
          <div key={ds.id}>
            <h4>{ds.tabLabel.replace(" · ", ", ")}</h4>
            <ul>
              {ds.methodologyBullets.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

export function Evidence() {
  return (
    <section
      id="evidence"
      data-scene="evidence"
      className="scene evidence"
      aria-labelledby="evidence-title"
    >
      <div className="page">
        <header className="evidence-head">
          <Heading id="evidence-title" text="Measured, then graded." />
          <p className="lead">
            135 agent runs on one 40-crate Rust workspace. Every coding run was graded after the
            agent exited: <code>cargo test</code>, <code>clippy</code> with warnings denied, a
            hidden spec test, and a new test in the diff.
          </p>
        </header>
        <TokenTiles />
        <Tradeoff />
        <ResultsTable />
        <Latency />
        <div className="losses">
          <h3>Where Engram does not win</h3>
          <ul>
            {LOSSES.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <Method />
        <p>
          <a href={BENCHMARK_REPORT_URL}>Read the full benchmark report</a>
        </p>
      </div>
    </section>
  );
}
