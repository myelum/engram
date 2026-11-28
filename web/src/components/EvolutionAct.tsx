/**
 * Act II — The Evolution (5-Stage Scroll-Driven Particle Choreography).
 * Pins cleanly on desktop viewports while scrolling morphs the 3D WebGL Engram Cortex across
 * `00 No Memory` -> `04 Engram v1.2`. Clickable stage pills `00`–`04` jump smoothly without
 * fighting scroll, and reduced-motion / mobile viewports switch seamlessly on click.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { SceneDirector } from "../lib/cortex-engine.ts";
import { EVOLUTION_STAGES } from "../lib/showcase-data.ts";
import { InlineCodeText } from "./InlineCodeText.tsx";

type EvolutionActProps = {
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly onStaticSceneChange: () => void;
};

const MAX_STAGE = EVOLUTION_STAGES.length - 1;

/** Renders the 5-stage pinned scroll-choreographed Evolution chamber. */
export function EvolutionAct({
  directorRef,
  reducedMotion,
  onStaticSceneChange,
}: EvolutionActProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const meterRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const pinnedRef = useRef(false);

  const stage = EVOLUTION_STAGES[activeIndex] ?? EVOLUTION_STAGES[0];

  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;

    const mq = window.matchMedia("(min-width: 60rem) and (min-height: 40rem)");
    const updatePinned = () => {
      pinnedRef.current = !reducedMotion && mq.matches;
    };
    updatePinned();

    let queued = false;
    const syncFromScroll = () => {
      queued = false;
      if (!pinnedRef.current) return;
      const rect = el.getBoundingClientRect();
      const travel = Math.max(1, el.offsetHeight - window.innerHeight);
      const raw = -rect.top / travel;
      if (raw < -0.25 || raw > 1.25) return;
      const clamped = Math.max(0, Math.min(1, raw));
      const phase = clamped * MAX_STAGE;
      directorRef.current.evolutionPhase = phase;
      const nextIdx = Math.round(phase);
      setActiveIndex((prev) => (prev === nextIdx ? prev : nextIdx));
      meterRef.current?.style.setProperty("--evo-fill", clamped.toFixed(4));
    };

    const onScroll = () => {
      if (!queued) {
        queued = true;
        window.requestAnimationFrame(syncFromScroll);
      }
    };

    mq.addEventListener("change", updatePinned);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", updatePinned, { passive: true });
    syncFromScroll();

    return () => {
      mq.removeEventListener("change", updatePinned);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", updatePinned);
    };
  }, [directorRef, reducedMotion]);

  function jumpToStage(index: number) {
    const clamped = Math.max(0, Math.min(MAX_STAGE, index));
    const el = sectionRef.current;
    directorRef.current.evolutionPhase = clamped;
    setActiveIndex(clamped);
    meterRef.current?.style.setProperty("--evo-fill", (clamped / MAX_STAGE).toFixed(4));

    if (el && pinnedRef.current) {
      const top = el.getBoundingClientRect().top + window.scrollY;
      const travel = Math.max(1, el.offsetHeight - window.innerHeight);
      const targetY = top + (clamped / MAX_STAGE) * travel;
      window.scrollTo({ top: targetY, behavior: "smooth" });
    } else if (reducedMotion) {
      directorRef.current.act = "evolution";
      onStaticSceneChange();
    }
  }

  return (
    <section
      ref={sectionRef}
      id="evolution"
      className={`act-evolution ${reducedMotion ? "act-evolution--static" : ""}`}
      aria-labelledby="evolution-heading"
    >
      <div className="evolution-sticky">
        <div className="evolution-shell">
          <header className="evolution-header">
            <div>
              <p className="eyebrow mono">Act II · The Evolution</p>
              <h2 id="evolution-heading" className="act-heading">
                Five leaps from amnesia to Merkle memory.
              </h2>
            </div>

            <div className="stage-pills" role="tablist" aria-label="Engram evolution stages">
              {EVOLUTION_STAGES.map((item) => {
                const isSelected = item.index === activeIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    id={`evo-tab-${item.id}`}
                    aria-selected={isSelected}
                    aria-controls={`evo-panel-${item.id}`}
                    className={`stage-pill ${isSelected ? "stage-pill--active" : ""}`}
                    onClick={() => jumpToStage(item.index)}
                  >
                    <span className="stage-pill__code mono">{item.code}</span>
                    <span className="stage-pill__label">{item.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          </header>

          {stage ? (
            <div className="evolution-grid">
              <article
                id={`evo-panel-${stage.id}`}
                role="tabpanel"
                aria-labelledby={`evo-tab-${stage.id}`}
                className="evolution-card glass-panel"
              >
                <div className="evolution-card__meta">
                  <span className="chip chip--accent mono">
                    {stage.code} · {stage.era}
                  </span>
                  {stage.badge ? (
                    <span className="chip chip--molten mono">{stage.badge}</span>
                  ) : null}
                </div>

                <h3 className="evolution-card__title">{stage.title}</h3>
                <p className="evolution-card__subtitle">{stage.subtitle}</p>
                <p className="evolution-card__summary">
                  <InlineCodeText text={stage.summary} />
                </p>

                <dl className="evolution-metrics" aria-label="Stage engineering benchmarks">
                  {stage.metrics.map((metric) => (
                    <div key={metric.label} className="evolution-metric">
                      <dt>{metric.label}</dt>
                      <dd className="mono tabular">{metric.value}</dd>
                    </div>
                  ))}
                </dl>

                <div className="evolution-card__controls">
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={activeIndex === 0}
                    onClick={() => jumpToStage(activeIndex - 1)}
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                    <span>Previous</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={activeIndex === MAX_STAGE}
                    onClick={() => jumpToStage(activeIndex + 1)}
                  >
                    <span>Next</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                  <span className="evolution-counter mono tabular">{stage.code} / 04</span>
                </div>
              </article>

              <div className="evolution-viewport-caption" aria-live="polite">
                <div className="geometry-readout mono">
                  <span className="geometry-readout__index">{stage.code}</span>
                  <span>{stage.geometryLabel}</span>
                </div>
              </div>
            </div>
          ) : null}

          <div ref={meterRef} className="evolution-progress" aria-hidden="true">
            <span className="evolution-progress__bar" />
          </div>
        </div>
      </div>
    </section>
  );
}
