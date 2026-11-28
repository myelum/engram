/**
 * Four-act public product showcase page coordinating zero-layout-thrash scroll-driven 3D
 * choreography across Act I (Orbital Approach), Act II (Evolution), Act III (Inside & Cooling),
 * and Act IV (Finale). Caches section bounds via ResizeObserver; scroll reads only `window.scrollY`.
 */

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { BenchmarksAct } from "../components/BenchmarksAct.tsx";
import { CoolingSimulator } from "../components/CoolingSimulator.tsx";
import { EvolutionAct } from "../components/EvolutionAct.tsx";
import { HeroAct } from "../components/HeroAct.tsx";
import { InsideEngramAct } from "../components/InsideEngramAct.tsx";
import { WireFinaleAct } from "../components/WireFinaleAct.tsx";
import type { SceneDirector } from "../lib/cortex-engine.ts";
import {
  evaluateScrollChoreography,
  measurePageBounds,
  type PageScrollBounds,
  stageIndexToScrollY,
} from "../lib/scroll-choreography.ts";

type LandingPageProps = {
  readonly overview: OverviewPayload | null;
  readonly isLive: boolean;
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly onStaticSceneChange: () => void;
};

/** Orchestrates layout-free scroll position -> continuous 3D SceneDirector transitions. */
export function LandingPage({
  overview,
  isLive,
  directorRef,
  reducedMotion,
  onStaticSceneChange,
}: LandingPageProps) {
  const [activeEvoIndex, setActiveEvoIndex] = useState(0);
  const evoMeterRef = useRef<HTMLDivElement | null>(null);
  const boundsRef = useRef<PageScrollBounds | null>(null);
  const pinnedRef = useRef(false);
  const manualEvoRef = useRef<number | null>(null);

  const syncFromScroll = useCallback(() => {
    const bounds = boundsRef.current;
    if (!bounds) return;

    const state = evaluateScrollChoreography(
      window.scrollY,
      bounds,
      pinnedRef.current,
      directorRef.current.coolingDay,
      manualEvoRef.current,
    );

    const d = directorRef.current;
    d.fromShape = state.fromShape;
    d.toShape = state.toShape;
    d.morph = state.morph;
    d.cameraY = state.cameraY;
    d.cameraZ = state.cameraZ;
    d.coolWeight = state.coolWeight;

    setActiveEvoIndex((prev) =>
      prev === state.evolutionStageIndex ? prev : state.evolutionStageIndex,
    );
    evoMeterRef.current?.style.setProperty("--evo-fill", state.evolutionProgress.toFixed(4));
  }, [directorRef]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 60rem) and (min-height: 40rem)");
    const refreshBounds = () => {
      pinnedRef.current = !reducedMotion && mq.matches;
      if (pinnedRef.current) manualEvoRef.current = null;
      boundsRef.current = measurePageBounds();
      syncFromScroll();
    };

    let queued = false;
    const onScroll = () => {
      if (!queued) {
        queued = true;
        window.requestAnimationFrame(() => {
          queued = false;
          syncFromScroll();
        });
      }
    };

    const observer = new ResizeObserver(refreshBounds);
    const mainEl = document.querySelector(".showcase-main");
    if (mainEl) observer.observe(mainEl);

    mq.addEventListener("change", refreshBounds);
    window.addEventListener("resize", refreshBounds, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });

    refreshBounds();
    return () => {
      observer.disconnect();
      mq.removeEventListener("change", refreshBounds);
      window.removeEventListener("resize", refreshBounds);
      window.removeEventListener("scroll", onScroll);
    };
  }, [reducedMotion, syncFromScroll]);

  const selectEvolutionStage = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(4, index));
      const bounds = boundsRef.current ?? measurePageBounds();
      if (bounds) boundsRef.current = bounds;

      if (bounds && pinnedRef.current) {
        const targetY = stageIndexToScrollY(clamped, bounds, true);
        setActiveEvoIndex(clamped);
        evoMeterRef.current?.style.setProperty("--evo-fill", (clamped / 4).toFixed(4));
        window.scrollTo({ top: targetY, behavior: "smooth" });
        return;
      }

      manualEvoRef.current = clamped;
      setActiveEvoIndex(clamped);
      evoMeterRef.current?.style.setProperty("--evo-fill", (clamped / 4).toFixed(4));
      syncFromScroll();
      if (reducedMotion) onStaticSceneChange();
    },
    [onStaticSceneChange, reducedMotion, syncFromScroll],
  );

  function enterEngram() {
    const bounds = boundsRef.current;
    if (bounds) {
      window.scrollTo({
        top: bounds.evolution.top,
        behavior: reducedMotion ? "auto" : "smooth",
      });
      return;
    }
    const target = document.getElementById("evolution");
    target?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth" });
  }

  return (
    <main className="showcase-main">
      <HeroAct overview={overview} isLive={isLive} onEnterEngram={enterEngram} />
      <EvolutionAct
        activeIndex={activeEvoIndex}
        meterRef={evoMeterRef}
        reducedMotion={reducedMotion}
        onSelectStage={selectEvolutionStage}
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
      <BenchmarksAct overview={overview} />
      <WireFinaleAct overview={overview} />
    </main>
  );
}
