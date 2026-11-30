/** Median prompt tokens to ship a verified fix, as stacks of 4,096-token squares. */

import { useRef, useState } from "react";
import { useInView } from "../hooks/useInView.ts";
import { percentReduction } from "../lib/benchmark-data.ts";
import { getCodingDataset } from "../lib/coding-benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";
import {
  type CodingView,
  type PassingResult,
  passingCodingResults,
  RELEASE_ARM_NAMES,
  RELEASE_MODEL_NAMES,
  type ReleaseArm,
} from "../lib/release-benchmark-data.ts";
import { TILE_TOKENS, tilesFor } from "../lib/tiles.ts";

/** Neon has no 1.5.0 runs, so it is its own view and is never compared across setups. */
type View = CodingView | "neon";

const VIEWS: readonly { readonly id: View; readonly label: string }[] = [
  { id: "both", label: "Both models" },
  { id: "deepseek", label: RELEASE_MODEL_NAMES.deepseek },
  { id: "qwen", label: RELEASE_MODEL_NAMES.qwen },
  { id: "neon", label: "Gemini Neon, 1.4 only" },
];

type Arm = {
  readonly id: ReleaseArm;
  readonly tokens: number;
  readonly pass: string;
  readonly note?: string | undefined;
  readonly allRunsTokens?: number | undefined;
};

const ORDER: readonly ReleaseArm[] = ["engram", "previous", "handoff", "scratch"];

const asArm = (row: PassingResult): Arm => ({
  id: row.arm,
  tokens: row.tokens,
  allRunsTokens: row.allRunsTokens,
  pass: `${row.passed}/${row.runs} · ${row.wallSeconds.toFixed(1)} s`,
});

function arms(view: View): readonly Arm[] {
  if (view === "neon") {
    const ds = getCodingDataset("neon");
    return [
      { id: "previous", tokens: ds.engramTokens, pass: ds.engramPassText },
      { id: "handoff", tokens: ds.handoffTokens, pass: ds.handoffPassText },
      {
        id: "scratch",
        tokens: ds.scratchTokens,
        pass: ds.scratchPassText,
        note: ds.scratchTokensNote,
      },
    ];
  }
  const rows = passingCodingResults(view);
  return ORDER.flatMap((arm) => rows.filter((row) => row.arm === arm).map(asArm));
}

const change = (from: number, to: number) => {
  const saved = Math.round(percentReduction(from, to));
  return `${Math.abs(saved)}% ${saved < 0 ? "more" : "fewer"} tokens`;
};

/** The headline, with passes first so a loss is never hidden behind a token saving. */
export function Finding({ view }: { readonly view: View }) {
  const rows = view === "neon" ? [] : passingCodingResults(view);
  const pick = (arm: ReleaseArm) => rows.find((r) => r.arm === arm);
  const engram = pick("engram");
  const previous = pick("previous");
  const scratch = pick("scratch");
  if (!engram || !previous || !scratch) {
    const ds = getCodingDataset("neon");
    return (
      <p className="finding">
        In the earlier setup, 1.4.0 passed {ds.engramPassText.split(" · ")[0]} runs and read{" "}
        <strong className="num">{change(ds.handoffTokens, ds.engramTokens)}</strong> than a written
        handoff.
      </p>
    );
  }
  return (
    <p className="finding">
      1.5.0 passed{" "}
      <strong className="num">
        {engram.passed}&nbsp;of&nbsp;{engram.runs} runs, 1.4.0 passed {previous.passed}
        &nbsp;of&nbsp;
        {previous.runs}
      </strong>
      . In passing runs it read {change(previous.tokens, engram.tokens)} than 1.4.0 and{" "}
      {change(scratch.tokens, engram.tokens)} than starting from scratch.
    </p>
  );
}

/** `✓`/`✕`, runs passed and median time, from "n/m · t s". */
export function Passes({ text }: { readonly text: string }) {
  const [ratio = "", time = ""] = text.split(" · ");
  const [passed = 0, runs = 0] = ratio.split("/").map(Number);
  const clean = passed === runs;
  return (
    <p className="passes">
      <span className={clean ? "ok" : "fail"} aria-hidden="true">
        {clean ? "✓" : "✕"}
      </span>
      <span className="num">
        {passed} of {runs} passed, {time.replace(" s", "\u00a0s")}
      </span>
    </p>
  );
}

/** One square per 4,096 tokens, the last one part filled. */
export function Stack({ tokens, arm }: { readonly tokens: number; readonly arm: ReleaseArm }) {
  const { full, rest } = tilesFor(tokens);
  const count = full + (rest ? 1 : 0);
  return (
    <div className="stack" data-arm={arm} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="square"
          style={{
            transitionDelay: `${Math.min(900, i * 9)}ms`,
            ["--fill" as string]: i < full ? 1 : rest / TILE_TOKENS,
          }}
        />
      ))}
    </div>
  );
}

export function TokenTiles() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.25);
  const [view, setView] = useState<View>("both");
  const shown = arms(view);
  const note = shown.find((arm) => arm.note)?.note;

  return (
    <div ref={ref} className="exhibit" data-seen={seen}>
      <div className="exhibit-head">
        <div>
          <h3>Prompt tokens to ship a verified fix</h3>
          <p className="note">
            {view === "neon"
              ? "Earlier setup: Antigravity CLI, 6 runs, no 1.5.0 runs. Do not compare with the other views."
              : "Two real Rust bugs in the isolated 1.5.0 benchmark."}{" "}
            Medians of passing runs only. One square is 4,096 tokens.
          </p>
        </div>
        <fieldset className="segmented">
          <legend className="sr-only">Model</legend>
          {VIEWS.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={option.id === view}
              onClick={() => setView(option.id)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>
      <Finding view={view} />
      <ol className="arms" data-count={shown.length}>
        {shown.map((arm) => (
          <li key={arm.id} data-arm={arm.id}>
            <Stack tokens={arm.tokens} arm={arm.id} />
            <p className="arm-tokens num">
              {formatNumber(arm.tokens)}
              {arm.note ? "*" : ""}
            </p>
            <p className="arm-name">{RELEASE_ARM_NAMES[arm.id]}</p>
            <div>
              <Passes text={arm.pass} />
              {arm.allRunsTokens ? (
                <p className="all-runs num">
                  All runs, failures included: {formatNumber(arm.allRunsTokens)}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
      {note ? <p className="note">* {note}.</p> : null}
    </div>
  );
}
