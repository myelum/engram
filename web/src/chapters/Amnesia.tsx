/** The problem, in squares of 4,096 tokens: what a fresh session reads before it can act. */

import { useCallback, useRef } from "react";
import { Heading } from "../components/Heading.tsx";
import { useScrubbed } from "../hooks/useScrubbed.ts";
import { formatNumber } from "../lib/format.ts";
import { amnesiaTiles } from "../lib/progress.ts";
import { TILE_TOKENS } from "../lib/tiles.ts";
import { useStageOff } from "../stage/availability.ts";

const BEATS = [
  "Before it edits a line, a fresh agent has to learn what was decided, what still passes and which rules apply here.",
  "Re-reading a 40-crate Rust workspace to get oriented costs 45,000 to 440,000 prompt tokens.",
  "A written handoff looks cheap. Then a file changes, and the note still says the tests pass.",
  "Pin every rule to every session, and the rules crowd out the work.",
  "Engram answers with one square: a boot packet of 4,096 tokens by default.",
] as const;

function beatAt(local: number): number {
  if (local < 0.3) return 0;
  if (local < 0.52) return 1;
  if (local < 0.66) return 2;
  if (local < 0.8) return 3;
  return 4;
}

/** The same squares as plain boxes, for browsers without WebGL. */
function StillTiles({ count, lead }: { readonly count: number; readonly lead: boolean }) {
  return (
    <div className="still-tiles" data-lead={lead} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

export function Amnesia() {
  const off = useStageOff();
  const ref = useRef<HTMLElement>(null);
  const read = useCallback((local: number) => {
    const beat = beatAt(local);
    return `${beat}:${beat === 4 ? 1 : Math.round(amnesiaTiles(local))}`;
  }, []);
  const [beat = 0, tiles = 1] = useScrubbed(ref, read).split(":").map(Number);

  return (
    <section
      ref={ref}
      id="amnesia"
      data-scene="amnesia"
      className="scene amnesia"
      aria-labelledby="amnesia-title"
    >
      <div className="stick">
        {off ? <StillTiles count={tiles} lead={beat === 4} /> : null}
        <div className="copy">
          <Heading id="amnesia-title" text="Every new session starts by reading." />
          <p className="counter">
            <span className="counter-number num">{formatNumber(tiles * TILE_TOKENS)}</span>
            <span className="caption">
              tokens, drawn as {tiles === 1 ? "one square" : `${tiles} squares`} of{" "}
              {formatNumber(TILE_TOKENS)}
            </span>
          </p>
          <ol className="beats">
            {BEATS.map((text, i) => (
              <li key={text} data-active={i === beat}>
                {text}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
