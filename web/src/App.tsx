/** The page: one 3D stage behind nine chapters. */

import { useEffect } from "react";
import { Amnesia } from "./chapters/Amnesia.tsx";
import { Engrave } from "./chapters/Engrave.tsx";
import { Evidence } from "./chapters/Evidence.tsx";
import { Handoff } from "./chapters/Handoff.tsx";
import { Heat } from "./chapters/Heat.tsx";
import { Hero } from "./chapters/Hero.tsx";
import { Leases } from "./chapters/Leases.tsx";
import { Ledger } from "./chapters/Ledger.tsx";
import { Releases } from "./chapters/Releases.tsx";
import { Start } from "./chapters/Start.tsx";
import { Trust } from "./chapters/Trust.tsx";
import { ChapterRail } from "./components/ChapterRail.tsx";
import { Nav } from "./components/Nav.tsx";
import { useOverview } from "./hooks/useOverview.ts";
import { useReducedMotion } from "./hooks/useReducedMotion.ts";
import { useTheme } from "./hooks/useTheme.ts";
import { StageCanvas } from "./stage/StageCanvas.tsx";
import { stageStore } from "./stage/store.ts";

export function App() {
  const { theme, toggleTheme } = useTheme();
  const reducedMotion = useReducedMotion();
  const { overview } = useOverview();
  const headSeed = overview?.latestSnapshotShort ?? "engram";

  useEffect(() => {
    stageStore.set({ headSeed });
  }, [headSeed]);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <StageCanvas theme={theme} reducedMotion={reducedMotion} />
      <Nav theme={theme} onToggleTheme={toggleTheme} />
      <ChapterRail />
      <main id="main">
        <Hero overview={overview} headSeed={headSeed} />
        <Amnesia />
        <Ledger overview={overview} />
        <Engrave />
        <Heat />
        <Handoff />
        <Trust />
        <Leases />
        <Evidence />
        <Releases />
        <Start overview={overview} headSeed={headSeed} />
      </main>
    </>
  );
}
