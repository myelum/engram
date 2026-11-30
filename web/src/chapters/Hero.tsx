/** Opening: the promise, and the figure engraved from the live ledger HEAD. */

import { type CSSProperties, useRef } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { Heading } from "../components/Heading.tsx";
import { StaticFigure } from "../components/StaticFigure.tsx";
import { useScrubbed } from "../hooks/useScrubbed.ts";
import { formatBucharestTime, formatNumber } from "../lib/format.ts";
import { ramp } from "../lib/progress.ts";

type Props = {
  readonly overview: OverviewPayload | null;
  readonly headSeed: string;
};

function Reading({ overview }: { readonly overview: OverviewPayload }) {
  const t = overview.totals;
  const rows = [
    ["Snapshot", formatNumber(overview.latestSnapshotSeq)],
    ["Memories", `${formatNumber(t.memories)}, ${formatNumber(t.pinnedMemories)} pinned`],
    ["Stories done", `${formatNumber(t.done)} of ${formatNumber(t.stories)}`],
    ["Symbols indexed", formatNumber(t.indexedSymbols)],
  ];
  return (
    <>
      <p className="live-hash mono">
        <span className="live-dot" aria-hidden="true" />
        {overview.latestSnapshotShort ?? "empty ledger"}
      </p>
      <p className="live-note">
        The figure is drawn from this hash, the live head of Engram’s own ledger at{" "}
        {formatBucharestTime(overview.serverTime)} Bucharest time.
      </p>
      <dl className="live-list">
        {rows.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd className="num">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** How far the opening has been scrolled away, in steps coarse enough to render cheaply. */
const leaving = (local: number): number => Math.round(ramp(local, 0.05, 0.45) * 40) / 40;

export function Hero({ overview, headSeed }: Props) {
  const ref = useRef<HTMLElement>(null);
  const leave = useScrubbed(ref, leaving);

  return (
    <section
      ref={ref}
      id="top"
      data-scene="top"
      className="scene hero"
      aria-labelledby="hero-title"
      style={{ "--leave": leave } as CSSProperties}
    >
      <div className="stick">
        <StaticFigure seed={headSeed} />
        <div className="hero-copy">
          <Heading level={1} id="hero-title" text="Pick up where the last agent stopped." />
          <p className="lead">
            Engram is local, verifiable project memory and a code index for coding agents. One Rust
            binary. No daemon, no cloud, no embeddings.
          </p>
          <div className="actions">
            <a className="button button-solid" href="#start">
              Get started
            </a>
            <a className="button button-line" href="#evidence">
              Read the benchmarks
            </a>
          </div>
        </div>
        <aside className="live" aria-label="Live ledger behind this page">
          {overview ? (
            <Reading overview={overview} />
          ) : (
            <p className="live-note">The ledger is not reachable right now.</p>
          )}
        </aside>
      </div>
    </section>
  );
}
