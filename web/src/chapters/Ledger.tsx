/** The append-only snapshot chain, flown through from A to the rollback R. */

import { useCallback, useRef } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { Heading } from "../components/Heading.tsx";
import { StageLabel } from "../components/StageLabel.tsx";
import { StaticFigure } from "../components/StaticFigure.tsx";
import { useScrubbed } from "../hooks/useScrubbed.ts";
import { formatNumber } from "../lib/format.ts";
import { LEDGER_PLATES } from "../stage/formations/plates.ts";

const LABELS = ["Snapshot A", "Snapshot B", "Snapshot C", "R, a rollback to A"] as const;

export function Ledger({ overview }: { readonly overview: OverviewPayload | null }) {
  const ref = useRef<HTMLElement>(null);
  const back = useScrubbed(
    ref,
    useCallback((local: number) => local > 0.55, []),
  );

  return (
    <section
      ref={ref}
      id="ledger"
      data-scene="ledger"
      className="scene ledger"
      aria-labelledby="ledger-title"
    >
      {LEDGER_PLATES.map(([x, y, z], i) => (
        <StageLabel key={LABELS[i]} scene="ledger" point={[x, y + 1.98, z]}>
          {LABELS[i]}
        </StageLabel>
      ))}
      <div className="stick">
        <StaticFigure seed={`${overview?.latestSnapshotShort ?? "engram"}:A`} />
        <div className="copy">
          <Heading id="ledger-title" text="Nothing it learns is erased." />
          <p className="lead">
            Every commit seals memories, stories and their dependencies into a SHA-256 snapshot that
            names its parent.
          </p>
          <div className="swap">
            <p data-active={!back}>
              Snapshots form a chain. <code>engram check</code> verifies the database, its search
              index and every hash in the chain.
            </p>
            <p data-active={back}>
              Rolling back to A appends a new snapshot, R. R holds what A knew, so it draws the same
              figure. B and C stay readable, and your files are not touched.
            </p>
          </div>
          {overview ? (
            <p className="note">
              Behind this page: {formatNumber(overview.latestSnapshotSeq)} snapshots in one ledger
              of {formatNumber(overview.totals.stories)} stories.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
