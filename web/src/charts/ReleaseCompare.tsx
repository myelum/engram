/** 1.4.0 against 1.5.0 on the same sandboxed tasks: tokens as squares, then every number. */

import { useRef, useState } from "react";
import { useInView } from "../hooks/useInView.ts";
import { percentReduction } from "../lib/benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";
import {
  getReleaseSuite,
  RELEASE_ARM_NAMES,
  RELEASE_SUITES,
  type ReleaseArm,
  type ReleaseResult,
  type ReleaseSuite,
  type ReleaseSuiteId,
  releaseResult,
  releaseRunCount,
} from "../lib/release-benchmark-data.ts";
import { Passes, Stack } from "./TokenTiles.tsx";

const TABLE_ARMS: readonly ReleaseArm[] = ["scratch", "handoff", "previous", "engram"];

const seconds = (row: ReleaseResult) => `${row.wallSeconds.toFixed(1)} s`;

/** The headline of one suite, with its numbers taken from the data. */
function Finding({ suite }: { readonly suite: ReleaseSuite }) {
  const engram = releaseResult(suite, "engram");
  const previous = releaseResult(suite, "previous");
  const handoff = releaseResult(suite, "handoff");
  if (!engram || !previous) return null;
  if (suite.id === "discovery") {
    const factor = (previous.tokens / engram.tokens).toFixed(1);
    return (
      <p className="finding">
        Finding code, 1.5.0 read <strong className="num">{factor}× fewer tokens</strong> than 1.4.0,
        and stayed close to plain search.
      </p>
    );
  }
  if (suite.id === "coding") {
    return (
      <p className="finding">
        Fixing bugs, 1.5.0 read about as much as 1.4.0 and{" "}
        <strong className="num">passed fewer runs</strong>: {engram.passed} of {engram.runs} against{" "}
        {previous.passed} of {previous.runs}.
      </p>
    );
  }
  const saved = handoff ? Math.round(percentReduction(handoff.tokens, engram.tokens)) : 0;
  return (
    <p className="finding">
      Resuming, 1.5.0 passed {engram.passed} of {engram.runs} runs and read{" "}
      <strong className="num">{saved}% fewer tokens</strong> than a written handoff.
    </p>
  );
}

/** Every suite and arm: median prompt tokens, then runs passed and median wall time. */
function ReleaseTable() {
  return (
    <>
      <p className="note">
        Each cell: median prompt tokens, then runs passed and median wall time.
      </p>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: keyboards must be able to scroll the table */}
      <section className="table-scroll" aria-label="1.4.0 against 1.5.0 table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Task</th>
              {TABLE_ARMS.map((arm) => (
                <th key={arm} scope="col">
                  {RELEASE_ARM_NAMES[arm]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RELEASE_SUITES.map((suite) => (
              <tr key={suite.id}>
                <th scope="row">{suite.label}</th>
                {TABLE_ARMS.map((arm) => {
                  const row = releaseResult(suite, arm);
                  return (
                    <td key={arm} className="num" data-column={RELEASE_ARM_NAMES[arm]}>
                      {row ? (
                        <span className="cell">
                          {formatNumber(row.tokens)}
                          <span className="sub">
                            {row.passed}/{row.runs}, {seconds(row)}
                          </span>
                        </span>
                      ) : (
                        <span className="sub">not run</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

export function ReleaseCompare() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.25);
  const [id, setId] = useState<ReleaseSuiteId>("resume");
  const suite = getReleaseSuite(id);

  return (
    <div ref={ref} className="exhibit" data-seen={seen}>
      <div className="exhibit-head">
        <div>
          <h3>Engram 1.5.0 against 1.4.0</h3>
          <p className="note">
            {releaseRunCount()} sandboxed runs with DeepSeek v4.1 Flash and Qwen 4 Max. Median
            prompt tokens of both. One square is 4,096 tokens.
          </p>
        </div>
        <fieldset className="segmented">
          <legend className="sr-only">Task</legend>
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
      <Finding suite={suite} />
      <ol className="arms" data-count={suite.results.length}>
        {suite.results.map((row) => (
          <li key={row.arm} data-arm={row.arm}>
            <Stack tokens={row.tokens} arm={row.arm} />
            <p className="arm-tokens num">{formatNumber(row.tokens)}</p>
            <p className="arm-name">{RELEASE_ARM_NAMES[row.arm]}</p>
            <Passes text={`${row.passed}/${row.runs} · ${seconds(row)}`} />
          </li>
        ))}
      </ol>
      <p className="note">{suite.caption}</p>
      <ReleaseTable />
    </div>
  );
}
