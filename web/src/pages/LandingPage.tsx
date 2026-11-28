/**
 * Four-act public product showcase page coordinating scroll-driven 3D camera kinematics
 * across Act I (Orbital Approach), Act II (Evolution), Act III (Inside & Cooling), and Act IV (Finale).
 */

import { type RefObject, useEffect } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { CoolingSimulator } from "../components/CoolingSimulator.tsx";
import { EvolutionAct } from "../components/EvolutionAct.tsx";
import { HeroAct } from "../components/HeroAct.tsx";
import { InsideEngramAct } from "../components/InsideEngramAct.tsx";
import { WireFinaleAct } from "../components/WireFinaleAct.tsx";
import type { SceneDirector } from "../lib/cortex-engine.ts";

type LandingPageProps = {
  readonly overview: OverviewPayload | null;
  readonly isLive: boolean;
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly onStaticSceneChange: () => void;
};

/** Orchestrates scroll position -> 3D SceneDirector transitions across all 4 acts. */
export function LandingPage({
  overview,
  isLive,
  directorRef,
  reducedMotion,
  onStaticSceneChange,
}: LandingPageProps) {
  useEffect(() => {
    let queued = false;

    const updateDirector = () => {
      queued = false;
      const heroEl = document.getElementById("orbital-approach");
      const evoEl = document.getElementById("evolution");
      const insideEl = document.getElementById("inside");
      const coolingEl = document.getElementById("cooling");
      const wireEl = document.getElementById("wire");
      if (!heroEl || !evoEl || !insideEl || !coolingEl || !wireEl) return;

      const vh = Math.max(1, window.innerHeight);
      const mid = vh * 0.48;
      const heroRect = heroEl.getBoundingClientRect();
      const evoRect = evoEl.getBoundingClientRect();
      const insideRect = insideEl.getBoundingClientRect();
      const coolingRect = coolingEl.getBoundingClientRect();
      const wireRect = wireEl.getBoundingClientRect();

      // Smooth zoom-in dive progress across the lower half of Act I into Act II
      const diveRaw = -heroRect.top / Math.max(1, heroRect.height * 0.85);
      directorRef.current.heroDive = Math.max(0, Math.min(1, diveRaw));

      // Smooth pullback progress as Act IV enters view
      const pullRaw = (vh - wireRect.top) / Math.max(1, vh * 1.05);
      directorRef.current.finalePullback = Math.max(0, Math.min(1, pullRaw));

      if (wireRect.top <= mid) {
        directorRef.current.act = "finale";
      } else if (coolingRect.top <= mid) {
        directorRef.current.act = "cooling";
      } else if (insideRect.top <= mid) {
        directorRef.current.act = "inside";
      } else if (evoRect.top <= mid) {
        directorRef.current.act = "evolution";
      } else {
        directorRef.current.act = "hero";
      }
    };

    const onScroll = () => {
      if (!queued) {
        queued = true;
        window.requestAnimationFrame(updateDirector);
      }
    };

    updateDirector();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [directorRef]);

  function enterEngram() {
    const target = document.getElementById("evolution");
    target?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth" });
  }

  return (
    <main className="showcase-main">
      <HeroAct overview={overview} isLive={isLive} onEnterEngram={enterEngram} />
      <EvolutionAct
        directorRef={directorRef}
        reducedMotion={reducedMotion}
        onStaticSceneChange={onStaticSceneChange}
      />
      <InsideEngramAct
        overview={overview}
        directorRef={directorRef}
        reducedMotion={reducedMotion}
        onStaticSceneChange={onStaticSceneChange}
      />
      <CoolingSimulator
        directorRef={directorRef}
        reducedMotion={reducedMotion}
        onStaticSceneChange={onStaticSceneChange}
      />
      <WireFinaleAct overview={overview} />
    </main>
  );
}
