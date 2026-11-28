/**
 * Empirical Benchmarks section (`id="benchmarks"`) placed between Cooling and Wire Finale.
 * Orchestrates the Artificial Analysis-style Pareto Frontier, Version Evolution & Sublinear
 * Merkle Scaling chamber, and Live 14-Hour Production Velocity Curve with 100% measured data.
 */

import type { OverviewPayload } from "../../server/types.ts";
import { ParetoChart } from "./charts/ParetoChart.tsx";
import { ProductionVelocityChart } from "./charts/ProductionVelocityChart.tsx";
import { VersionCurveChart } from "./charts/VersionCurveChart.tsx";

type BenchmarksActProps = {
  readonly overview: OverviewPayload | null;
};

/** Renders the Empirical Benchmarks showcase section with verified monorepo measurements. */
export function BenchmarksAct({ overview }: BenchmarksActProps) {
  return (
    <section
      id="benchmarks"
      className="act-section act-benchmarks"
      aria-labelledby="benchmarks-heading"
    >
      <header className="section-head">
        <div>
          <p className="eyebrow mono">Empirical Benchmarks · Verified Measurements</p>
          <h2 id="benchmarks-heading" className="act-heading">
            Measured gains, not benchmarks on toy repos.
          </h2>
        </div>

        <div className="bench-lead-col">
          <p className="section-lead">
            Every coordinate below was captured on a live{" "}
            <span className="bench-lead-strong">
              40-crate Rust monorepo (4,582 source files, 196 Wave-1 tickets)
            </span>{" "}
            — comparing cold no-memory starts, raw markdown plans, manual prose handoffs, Beads, and
            Engram <span className="mono">v1.0 → v1.2</span>.
          </p>
          <div className="bench-testbed-strip">
            <span className="chip mono">40-crate Rust monorepo</span>
            <span className="chip mono">4,582 indexed files · 196 tickets</span>
            {overview ? (
              <span className="chip chip--accent mono tabular">
                Live telemetry · seq {overview.latestSnapshotSeq}
              </span>
            ) : null}
          </div>
        </div>
      </header>

      <div className="bench-chambers">
        <ParetoChart />
        <VersionCurveChart />
        <ProductionVelocityChart />
      </div>
    </section>
  );
}
