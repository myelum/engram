/** Five releases, each engraving one more band, and what comes next. */

import { Heading } from "../components/Heading.tsx";
import { StaticFigure } from "../components/StaticFigure.tsx";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { NEXT, RELEASES } from "../lib/content.ts";
import { RELEASE_LAYERS } from "../stage/formations/plates.ts";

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
        {RELEASES.map((release, i) => (
          <li key={release.version}>
            <StaticFigure
              seed="engram-releases"
              layers={RELEASE_LAYERS[i] ?? 10}
              always={stacked}
            />
            <p className="release-version display">{release.version}</p>
            <h3>{release.title}</h3>
            <p>{release.detail}</p>
          </li>
        ))}
        <li className="release-next">
          <p className="release-version display">1.5</p>
          <h3>Not engraved yet</h3>
          <ul>
            {NEXT.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </li>
      </ol>
    </section>
  );
}
