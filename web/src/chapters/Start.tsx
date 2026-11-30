/** Four commands to begin, and the closing links. */

import type { OverviewPayload } from "../../server/types.ts";
import { CommandLine } from "../components/CommandLine.tsx";
import { Heading } from "../components/Heading.tsx";
import { Mark } from "../components/Mark.tsx";
import { StaticFigure } from "../components/StaticFigure.tsx";
import { BENCHMARK_REPORT_URL } from "../lib/benchmark-data.ts";
import { ARCHITECTURE_URL, QUICK_START, REPO_URL } from "../lib/content.ts";
import { formatBucharestTime } from "../lib/format.ts";

type Props = {
  readonly overview: OverviewPayload | null;
  readonly headSeed: string;
};

export function Start({ overview, headSeed }: Props) {
  return (
    <section id="start" data-scene="start" className="scene start" aria-labelledby="start-title">
      <StaticFigure seed={headSeed} />
      <div className="copy">
        <Heading id="start-title" text="Give the next session a memory." />
        <ol className="quick-start">
          {QUICK_START.map((step) => (
            <li key={step.command}>
              <CommandLine command={step.command} />
              <p className="note">{step.note}</p>
            </li>
          ))}
        </ol>
        <p className="lead">Then pick up a story, or hand it to another agent:</p>
        <CommandLine command="engram resume --story S42" />
        <CommandLine command="engram brief --story S42 --markdown" />
        <p className="note">
          One Rust binary, a ledger in <code>engram.db</code> and a disposable code index in{" "}
          <code>cache.db</code>.
        </p>
      </div>
      <footer className="footer">
        <p className="footer-brand">
          <Mark size={22} /> engram
        </p>
        <ul>
          <li>
            <a href={REPO_URL}>Source</a>
          </li>
          <li>
            <a href={ARCHITECTURE_URL}>Architecture</a>
          </li>
          <li>
            <a href={BENCHMARK_REPORT_URL}>Benchmark report</a>
          </li>
          <li>
            <a href="#top">Back to the figure</a>
          </li>
        </ul>
        {overview ? (
          <p className="note num">
            Live ledger at snapshot {overview.latestSnapshotSeq}, read{" "}
            {formatBucharestTime(overview.serverTime)}.
          </p>
        ) : null}
      </footer>
    </section>
  );
}
