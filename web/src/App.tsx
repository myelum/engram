/**
 * Root SPA shell for the public 4-act Engram product showcase,
 * mounting the persistent full-bleed Three.js Engram Cortex behind all four acts.
 */

import { useCallback, useRef, useState } from "react";
import { EngramCortexCanvas } from "./components/EngramCortexCanvas.tsx";
import { TopNav } from "./components/TopNav.tsx";
import { useOverview } from "./hooks/useOverview.ts";
import { useReducedMotion } from "./hooks/useReducedMotion.ts";
import { useTheme } from "./hooks/useTheme.ts";
import { createSceneDirector, type SceneDirector } from "./lib/cortex-engine.ts";
import { LandingPage } from "./pages/LandingPage.tsx";

/** Root Engram public showcase application. */
export function App() {
  const [staticRenderTick, setStaticRenderTick] = useState(0);
  const directorRef = useRef<SceneDirector>(createSceneDirector());
  const reducedMotion = useReducedMotion();
  const { theme, toggleTheme } = useTheme();
  const { overview, isLive } = useOverview();

  const triggerStaticRender = useCallback(() => {
    setStaticRenderTick((tick) => tick + 1);
  }, []);

  return (
    <>
      <EngramCortexCanvas
        directorRef={directorRef}
        reducedMotion={reducedMotion}
        staticRenderTick={staticRenderTick}
      />

      <TopNav isLive={isLive} theme={theme} onToggleTheme={toggleTheme} />

      <LandingPage
        overview={overview}
        isLive={isLive}
        directorRef={directorRef}
        reducedMotion={reducedMotion}
        onStaticSceneChange={triggerStaticRender}
      />
    </>
  );
}
