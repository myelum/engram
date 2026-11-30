/** Median prompt tokens to ship a verified fix, as stacks of 4,096-token squares. */

import { useRef, useState } from "react";
import { useInView } from "../hooks/useInView.ts";
import { percentReduction } from "../lib/benchmark-data.ts";
import {
  CODING_DATASETS,
  type CodingModelDataset,
  type CodingModelId,
  getCodingDataset,
} from "../lib/coding-benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";
import { TILE_TOKENS, tilesFor } from "../lib/tiles.ts";

/** The arm a stack or a pass line belongs to; sets its colour. */
export type StackArm = "engram" | "previous" | "handoff" | "scratch";

type Arm = {
  readonly id: "engram" | "handoff" | "scratch";
  readonly name: string;
  readonly tokens: number;
  readonly pass: string;
  readonly note?: string | undefined;
};

function arms(ds: CodingModelDataset): readonly Arm[] {
  return [
    { id: "engram", name: "Engram brief", tokens: ds.engramTokens, pass: ds.engramPassText },
    { id: "handoff", name: "Written handoff", tokens: ds.handoffTokens, pass: ds.handoffPassText },
    {
      id: "scratch",
      name: "From scratch",
      tokens: ds.scratchTokens,
      pass: ds.scratchPassText,
      note: ds.scratchTokensNote,
    },
  ];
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
        {passed} of {runs} passed, {time}
      </span>
    </p>
  );
}

/** One square per 4,096 tokens, the last one part filled. */
export function Stack({ tokens, arm }: { readonly tokens: number; readonly arm: StackArm }) {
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
  const [model, setModel] = useState<CodingModelId>("deepseek");
  const ds = getCodingDataset(model);
  const saved = Math.round(percentReduction(ds.scratchTokens, ds.engramTokens));

  return (
    <div ref={ref} className="exhibit" data-seen={seen}>
      <div className="exhibit-head">
        <div>
          <h3>Prompt tokens to ship a verified fix</h3>
          <p className="note">
            Two real Rust bugs, Engram 1.4. Median per run. One square is 4,096 tokens.
          </p>
        </div>
        <fieldset className="segmented">
          <legend className="sr-only">Model</legend>
          {CODING_DATASETS.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={option.id === model}
              onClick={() => setModel(option.id)}
            >
              {option.modelLabel}
            </button>
          ))}
        </fieldset>
      </div>
      <p className="finding">
        With Engram, {ds.modelLabel} read <strong className="num">{saved}% fewer tokens</strong>{" "}
        than starting from scratch
        {ds.scratchTokensNote ? "*" : ""}.
      </p>
      <ol className="arms">
        {arms(ds).map((arm) => (
          <li key={arm.id} data-arm={arm.id}>
            <Stack tokens={arm.tokens} arm={arm.id} />
            <p className="arm-tokens num">
              {formatNumber(arm.tokens)}
              {arm.note ? "*" : ""}
            </p>
            <p className="arm-name">{arm.name}</p>
            <Passes text={arm.pass} />
          </li>
        ))}
      </ol>
      {ds.scratchTokensNote ? <p className="note">* {ds.scratchTokensNote}.</p> : null}
      <p className="note">{ds.medianTimeSummary}</p>
    </div>
  );
}
