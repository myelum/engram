/**
 * Act II — The Evolution (5-Stage Scroll-Driven Particle Choreography).
 * Pins smoothly across `260vh` on desktop while scrolling morphs the GPU Engram Cortex across
 * `00 No Memory` -> `04 Engram v1.2`. Features instant clickable stage pills `00`–`04` and a
 * labeled step-tick progress footer integrating the active 3D geometry readout.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Fragment, type RefObject } from "react";
import { EVOLUTION_STAGES } from "../lib/showcase-data.ts";
import { InlineCodeText } from "./InlineCodeText.tsx";

type EvolutionActProps = {
  readonly activeIndex: number;
  readonly meterRef: RefObject<HTMLDivElement | null>;
  readonly reducedMotion: boolean;
  readonly onSelectStage: (index: number) => void;
};

const MAX_STAGE = EVOLUTION_STAGES.length - 1;

/** Renders the 5-stage pinned scroll-choreographed Evolution chamber. */
export function EvolutionAct({
  activeIndex,
  meterRef,
  reducedMotion,
  onSelectStage,
}: EvolutionActProps) {
  const stage = EVOLUTION_STAGES[activeIndex] ?? EVOLUTION_STAGES[0];

  return (
    <section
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
                    onClick={() => onSelectStage(item.index)}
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
                    onClick={() => onSelectStage(activeIndex - 1)}
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                    <span>Previous</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={activeIndex === MAX_STAGE}
                    onClick={() => onSelectStage(activeIndex + 1)}
                  >
                    <span>Next</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                  <span className="evolution-counter mono tabular">{stage.code} / 04</span>
                </div>
              </article>

              <div aria-hidden="true" />
            </div>
          ) : null}

          <div className="evolution-footer">
            <div className="evolution-footer__top">
              <nav className="evolution-ticks" aria-label="Evolution progress ticks">
                {EVOLUTION_STAGES.map((item, idx) => {
                  const isCurrent = item.index === activeIndex;
                  const isPassed = item.index < activeIndex;
                  return (
                    <Fragment key={item.id}>
                      {idx > 0 ? (
                        <span className="evolution-tick__sep mono" aria-hidden="true">
                          ·
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className={`evolution-tick mono ${isCurrent ? "evolution-tick--active" : ""} ${isPassed ? "evolution-tick--passed" : ""}`}
                        aria-current={isCurrent ? "step" : undefined}
                        onClick={() => onSelectStage(item.index)}
                      >
                        <span>{item.code}</span>
                        <span className="evolution-tick__label">{item.shortLabel}</span>
                      </button>
                    </Fragment>
                  );
                })}
              </nav>

              {stage ? (
                <div className="geometry-readout mono" aria-live="polite">
                  <span className="geometry-readout__dot" aria-hidden="true" />
                  <span className="geometry-readout__index">{stage.code}</span>
                  <span>{stage.geometryLabel}</span>
                </div>
              ) : null}
            </div>

            <div ref={meterRef} className="evolution-progress" aria-hidden="true">
              <span className="evolution-progress__bar" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
