/** The release row: older releases folded, the newest in a column each, then what comes next if announced. */

import { type CSSProperties, useId } from "react";
import { Heading } from "../components/Heading.tsx";
import { StaticFigure } from "../components/StaticFigure.tsx";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { discGrid, type ReleaseColumn } from "../lib/release-columns.ts";
import { RELEASE_ROW, releaseFigure } from "../stage/formations/plates.ts";

/** Folded releases listed in the open on desktop; more go behind a disclosure. */
const LISTED_OPENLY = 3;
/** Longest range, in characters, that stays on one line of its column; "1.0–1.1" has seven. */
const ONE_LINE_RANGE = 7;

type Older = Extract<ReleaseColumn, { kind: "older" }>;

// Built once: `StaticFigure` redraws whenever it is handed a new figure.
const FIGURES = RELEASE_ROW.map((column) => {
  if (column.kind === "planned") return [];
  const discs = column.kind === "older" ? column.discs : [column.disc];
  return discs.map((disc) => ({ major: disc.major, figure: releaseFigure(disc) }));
});

/** One small disc for each folded major, as the stage packs them. */
function OlderDiscs({ column, stacked }: { column: Older; stacked: boolean }) {
  const scale = discGrid(column.discs.length).slots[0]?.scale ?? 1;
  return (
    <div className="release-discs" style={{ "--disc-size": `${scale * 100}%` } as CSSProperties}>
      {/* The older column, when there is one, is always first. */}
      {FIGURES[0]?.map(({ major, figure }) => (
        <StaticFigure key={major} figure={figure} always={stacked} />
      ))}
    </div>
  );
}

function OlderLines({ column }: { column: Older }) {
  return (
    <ul className="release-lines">
      {column.releases.map((release) => (
        <li key={release.version}>
          <span className="num">{release.version}</span> {release.title}
        </li>
      ))}
    </ul>
  );
}

/** The older column's range; a long one breaks after its dash (`closing.css`). */
function RangeHeading({ range }: { range: string }) {
  const [first = "", last = ""] = range.split("–");
  return (
    <p
      className="release-version release-range display"
      data-long={range.length > ONE_LINE_RANGE || undefined}
      // The longer of the two lines, counting the dash, sets the size.
      style={{ "--line-chars": Math.max(first.length + 1, last.length) } as CSSProperties}
    >
      <span>{first}–</span>
      <span>{last}</span>
    </p>
  );
}

/** Stacked, the folded releases are one closed row; in the row they are the first column. */
function OlderColumn({ column, stacked }: { column: Older; stacked: boolean }) {
  const listId = useId();
  if (stacked) {
    return (
      <li className="release-older">
        <details>
          <summary>
            <span className="release-range display">{column.range}</span> Earlier releases
          </summary>
          <OlderDiscs column={column} stacked />
          <OlderLines column={column} />
        </details>
      </li>
    );
  }
  return (
    <li className="release-older">
      <OlderDiscs column={column} stacked={false} />
      <RangeHeading range={column.range} />
      <h3 id={listId}>Earlier releases</h3>
      {column.releases.length > LISTED_OPENLY ? (
        <div className="release-fold">
          <details>
            <summary>All {column.releases.length} releases</summary>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: keyboards must be able to scroll the list */}
            <section className="release-scroll" aria-labelledby={listId} tabIndex={0}>
              <OlderLines column={column} />
            </section>
          </details>
        </div>
      ) : (
        <OlderLines column={column} />
      )}
    </li>
  );
}

export function Releases() {
  const stacked = useMediaQuery("(max-width: 899px)");
  return (
    <section
      id="releases"
      data-scene="releases"
      className="scene releases"
      aria-labelledby="releases-title"
    >
      <header>
        <Heading id="releases-title" text="Each release engraved one more band." />
      </header>
      <div className="release-slot" data-slot="releases" aria-hidden="true" />
      <ol className="release-row">
        {RELEASE_ROW.map((column, i) => {
          if (column.kind === "older") {
            return <OlderColumn key="older" column={column} stacked={stacked} />;
          }
          if (column.kind === "planned") {
            return (
              <li key="planned" className="release-next">
                <p className="release-version display">{column.planned.version}</p>
                <h3>Not engraved yet</h3>
                <ul>
                  {column.planned.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </li>
            );
          }
          const { release } = column;
          return (
            <li key={release.version}>
              <StaticFigure figure={FIGURES[i]?.[0]?.figure ?? { layers: [] }} always={stacked} />
              <p className="release-version display">{release.version}</p>
              <h3>{release.title}</h3>
              <p>{release.detail}</p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
