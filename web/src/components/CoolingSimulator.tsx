/**
 * Act III-B — "Where Memory Cools": Silky 60–120fps Thermal Memory & 4,096-Token Boot Packer.
 * Drives the high-resolution normalized slider (`0..1000`, `day = 60 * q^1.5`), live memory
 * colors/weights, and Three.js `coolingDay` directly in `rAF` while committing React state ONLY
 * when boot-packet rank order swaps (firing Web Animations API FLIP) or a preset chip changes.
 */

import { Flame, Pause, Pin, Play } from "lucide-react";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { SceneDirector } from "../lib/cortex-engine.ts";
import {
  BOOT_BUDGET_TOKENS,
  bootOrderSignature,
  buildBootPacket,
  computeHeatAtDay,
  computeHeatAtDayFloat,
  dayOfSliderQ,
  HEAT_FLOOR,
  heatCssColor,
  heatTypography,
  MAX_SIM_DAY,
  MEMORY_KINDS,
  SAMPLE_MEMORIES,
  SLIDER_RESOLUTION,
  sliderQOfDay,
} from "../lib/heat-model.ts";

type CoolingSimulatorProps = {
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly onStaticSceneChange: () => void;
};

const DAY_PRESETS = [0, 7, 21, 60] as const;
const PLAY_DURATION_MS = 9000;
const PRESET_TWEEN_MS = 450;

function matchPresetDay(dayFloat: number): number | null {
  for (const preset of DAY_PRESETS) {
    if (Math.abs(dayFloat - preset) < 0.35) return preset;
  }
  return null;
}

/** Renders the continuous Day 0..60 cooling memory field & FLIP-reordering 4,096-token packet. */
export function CoolingSimulator({
  directorRef,
  reducedMotion,
  onStaticSceneChange,
}: CoolingSimulatorProps) {
  const [commitDay, setCommitDay] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const qRef = useRef(0);
  const animRafRef = useRef(0);
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const dayOutputRef = useRef<HTMLOutputElement | null>(null);
  const meanHeatRef = useRef<HTMLSpanElement | null>(null);
  const budgetChipRef = useRef<HTMLSpanElement | null>(null);
  const budgetFillRef = useRef<HTMLSpanElement | null>(null);

  const memItemRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const memHeatRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const packetRowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const packetHeatRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const prevTopsRef = useRef<Map<string, number>>(new Map());

  const packet = buildBootPacket(SAMPLE_MEMORIES, commitDay, BOOT_BUDGET_TOKENS);
  const orderSignature = bootOrderSignature(packet);
  const activePreset = matchPresetDay(commitDay);
  const lastOrderRef = useRef(orderSignature);
  const lastPresetRef = useRef<number | null>(activePreset);

  const cancelAnim = useCallback(() => {
    if (animRafRef.current) {
      window.cancelAnimationFrame(animRafRef.current);
      animRafRef.current = 0;
    }
  }, []);

  /** Directly updates 60–120fps visuals + Three.js uniform without React reconciliation churn. */
  const applyFrameVisuals = useCallback(
    (rawQ: number, allowReactCommit: boolean) => {
      const q = Math.max(0, Math.min(1, rawQ));
      qRef.current = q;
      const dayFloat = dayOfSliderQ(q);
      const displayDay = Math.round(dayFloat);

      directorRef.current.coolingDay = dayFloat;

      const sliderEl = sliderRef.current;
      if (sliderEl) {
        sliderEl.value = String(Math.round(q * SLIDER_RESOLUTION));
        sliderEl.style.setProperty("--slider-pct", `${(q * 100).toFixed(2)}%`);
        sliderEl.setAttribute("aria-valuetext", `Day ${displayDay} of ${MAX_SIM_DAY}`);
      }
      if (dayOutputRef.current) {
        dayOutputRef.current.textContent = String(displayDay);
      }

      const livePacket = buildBootPacket(SAMPLE_MEMORIES, dayFloat, BOOT_BUDGET_TOKENS);
      if (meanHeatRef.current) {
        meanHeatRef.current.textContent = `Mean heat ${livePacket.averageHeat}`;
      }
      if (budgetChipRef.current) {
        budgetChipRef.current.textContent = `${livePacket.usedTokens.toLocaleString("en-US")} / 4,096 tok`;
      }
      if (budgetFillRef.current) {
        const ratio = Math.min(1, livePacket.usedTokens / livePacket.budgetTokens);
        budgetFillRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }

      for (const mem of SAMPLE_MEMORIES) {
        const heatInt = computeHeatAtDay(mem, dayFloat);
        const heatFloat = computeHeatAtDayFloat(mem, dayFloat);
        const color = heatCssColor(heatFloat);
        const typo = heatTypography(heatFloat);
        const isCooled = !mem.pinned && heatInt < HEAT_FLOOR;

        const memLi = memItemRefs.current.get(mem.id);
        if (memLi) {
          memLi.style.setProperty("--mem-color", color);
          memLi.style.setProperty("--mem-weight", String(typo.weight));
          memLi.style.setProperty("--mem-tracking", typo.tracking);
          memLi.style.setProperty("--mem-opacity", String(typo.opacity));
          memLi.classList.toggle("memory-item--cooled", isCooled);
        }
        const memSpan = memHeatRefs.current.get(mem.id);
        if (memSpan) memSpan.textContent = String(heatInt);

        const pktLi = packetRowRefs.current.get(mem.id);
        if (pktLi) pktLi.style.setProperty("--row-color", color);
        const pktSpan = packetHeatRefs.current.get(mem.id);
        if (pktSpan) pktSpan.textContent = String(heatInt);
      }

      if (allowReactCommit) {
        const nextOrder = bootOrderSignature(livePacket);
        const nextPreset = matchPresetDay(dayFloat);
        if (nextOrder !== lastOrderRef.current || nextPreset !== lastPresetRef.current) {
          lastPresetRef.current = nextPreset;
          setCommitDay(dayFloat);
        }
      }
    },
    [directorRef],
  );

  // Sync direct DOM visuals after mount and run WAAPI FLIP strictly on boot-packet order swaps
  useLayoutEffect(() => {
    const nextTops = new Map<string, number>();
    for (const [id, el] of packetRowRefs.current) {
      nextTops.set(id, el.getBoundingClientRect().top);
    }

    if (!reducedMotion && orderSignature !== lastOrderRef.current) {
      for (const [id, el] of packetRowRefs.current) {
        const before = prevTopsRef.current.get(id);
        const after = nextTops.get(id);
        if (before === undefined || after === undefined) continue;
        const deltaY = before - after;
        if (Math.abs(deltaY) > 1.5) {
          el.animate([{ transform: `translateY(${deltaY}px)` }, { transform: "translateY(0)" }], {
            duration: 420,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          });
        }
      }
    }

    lastOrderRef.current = orderSignature;
    prevTopsRef.current = nextTops;
    applyFrameVisuals(qRef.current, false);
  }, [orderSignature, reducedMotion, applyFrameVisuals]);

  // Continuous 60–120fps playback loop (`Let time pass`)
  useEffect(() => {
    if (!isPlaying) return;
    cancelAnim();

    const startQ = qRef.current >= 0.999 ? 0 : qRef.current;
    if (startQ === 0) applyFrameVisuals(0, true);
    const remainingMs = Math.max(400, (1 - startQ) * PLAY_DURATION_MS);
    const startedAt = performance.now();

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / remainingMs);
      const nextQ = startQ + (1 - startQ) * progress;
      applyFrameVisuals(nextQ, true);
      if (reducedMotion) onStaticSceneChange();

      if (progress >= 1) {
        animRafRef.current = 0;
        applyFrameVisuals(1, true);
        setIsPlaying(false);
        return;
      }
      animRafRef.current = window.requestAnimationFrame(tick);
    };

    animRafRef.current = window.requestAnimationFrame(tick);
    return cancelAnim;
  }, [isPlaying, cancelAnim, applyFrameVisuals, reducedMotion, onStaticSceneChange]);

  // Clean up any preset tween on unmount
  useEffect(() => cancelAnim, [cancelAnim]);

  function onSliderInput(sliderSteps: number) {
    cancelAnim();
    if (isPlaying) setIsPlaying(false);
    const nextQ = Math.max(0, Math.min(1, sliderSteps / SLIDER_RESOLUTION));
    applyFrameVisuals(nextQ, true);
    if (reducedMotion) onStaticSceneChange();
  }

  function selectPreset(presetDay: number) {
    cancelAnim();
    if (isPlaying) setIsPlaying(false);
    const targetQ = sliderQOfDay(presetDay);
    if (reducedMotion) {
      applyFrameVisuals(targetQ, true);
      onStaticSceneChange();
      return;
    }

    const fromQ = qRef.current;
    if (Math.abs(targetQ - fromQ) < 0.0005) {
      applyFrameVisuals(targetQ, true);
      return;
    }

    const startedAt = performance.now();
    const step = (now: number) => {
      const rawT = Math.min(1, (now - startedAt) / PRESET_TWEEN_MS);
      const eased = 1 - (1 - rawT) ** 3;
      applyFrameVisuals(fromQ + (targetQ - fromQ) * eased, true);
      if (rawT < 1) {
        animRafRef.current = window.requestAnimationFrame(step);
      } else {
        animRafRef.current = 0;
        applyFrameVisuals(targetQ, true);
      }
    };
    animRafRef.current = window.requestAnimationFrame(step);
  }

  const budgetRatio = Math.min(1, packet.usedTokens / packet.budgetTokens);

  return (
    <section id="cooling" className="act-section act-cooling" aria-labelledby="cooling-heading">
      <header className="section-head">
        <div>
          <p className="eyebrow mono">Thermal Memory · Integer Half-Life</p>
          <h2 id="cooling-heading" className="act-heading">
            Where memory cools.
          </h2>
        </div>
        <p className="section-lead">
          Pinned invariants remain molten at <span className="mono">heat 1000</span> forever.
          Unpinned decisions, blockers, and file pointers cool along Engram&apos;s exact 256-step
          integer half-life curve — reordering the live <span className="mono">4,096</span>-token{" "}
          <span className="mono">cl100k_base</span> boot packet and cooling the 3D particle field
          behind you.
        </p>
      </header>

      <div className="cooling-deck glass-panel">
        <div className="cooling-controls">
          <div className="cooling-controls__main">
            <div className="cooling-day-readout">
              <span className="cooling-day-label">Day</span>
              <output
                ref={dayOutputRef}
                htmlFor="cooling-day-slider"
                className="cooling-day-value tabular"
              >
                {Math.round(commitDay)}
              </output>
              <span className="cooling-day-cap mono">/ {MAX_SIM_DAY}</span>
            </div>

            <div className="cooling-slider-track">
              <label htmlFor="cooling-day-slider" className="sr-only">
                Simulated days elapsed from 0 to {MAX_SIM_DAY}
              </label>
              <input
                ref={sliderRef}
                id="cooling-day-slider"
                type="range"
                className="thermal-slider"
                min={0}
                max={SLIDER_RESOLUTION}
                step={1}
                defaultValue={0}
                aria-valuetext={`Day ${Math.round(commitDay)} of ${MAX_SIM_DAY}`}
                onInput={(event) => onSliderInput(Number(event.currentTarget.value))}
                onChange={(event) => onSliderInput(Number(event.currentTarget.value))}
              />
            </div>

            <button
              type="button"
              className="btn btn--primary btn--sm cooling-play-btn"
              onClick={() => setIsPlaying((prev) => !prev)}
            >
              {isPlaying ? (
                <>
                  <Pause size={14} aria-hidden="true" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play size={14} aria-hidden="true" />
                  <span>Let time pass</span>
                </>
              )}
            </button>
          </div>

          <fieldset className="cooling-controls__presets">
            <legend className="sr-only">Jump to simulated day</legend>
            <span className="cooling-presets__label mono" aria-hidden="true">
              Horizon
            </span>
            <div className="cooling-presets__chips">
              {DAY_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`preset-chip mono ${activePreset === preset ? "preset-chip--active" : ""}`}
                  onClick={() => selectPreset(preset)}
                >
                  Day {preset}
                </button>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="cooling-columns">
          <div className="memory-field">
            <div className="column-head mono">
              <span>Memory ledger · {SAMPLE_MEMORIES.length} entries</span>
              <span ref={meanHeatRef} className="tabular">
                Mean heat {packet.averageHeat}
              </span>
            </div>

            <ul className="memory-list" aria-label="Simulated Engram memories">
              {SAMPLE_MEMORIES.map((mem) => {
                const heat = computeHeatAtDay(mem, commitDay);
                const typo = heatTypography(heat);
                const color = heatCssColor(heat);
                const kind = MEMORY_KINDS[mem.kind];
                const isCooled = !mem.pinned && heat < HEAT_FLOOR;
                const styleVars = {
                  "--mem-color": color,
                  "--mem-weight": typo.weight,
                  "--mem-tracking": typo.tracking,
                  "--mem-opacity": typo.opacity,
                } as CSSProperties;

                return (
                  <li
                    key={mem.id}
                    ref={(el) => {
                      if (el) memItemRefs.current.set(mem.id, el);
                      else memItemRefs.current.delete(mem.id);
                    }}
                    className={`memory-item ${isCooled ? "memory-item--cooled" : ""}`}
                    style={styleVars}
                  >
                    <div className="memory-item__heat mono tabular">
                      {mem.pinned ? (
                        <Pin size={12} aria-hidden="true" />
                      ) : (
                        <Flame size={12} aria-hidden="true" />
                      )}
                      <span className="sr-only">Heat </span>
                      <span
                        ref={(el) => {
                          if (el) memHeatRefs.current.set(mem.id, el);
                          else memHeatRefs.current.delete(mem.id);
                        }}
                      >
                        {heat}
                      </span>
                    </div>
                    <div className="memory-item__body">
                      <p className="memory-item__text">{mem.text}</p>
                      <p className="memory-item__meta mono">
                        <span>{mem.id}</span>
                        <span>·</span>
                        <span>{kind.label}</span>
                        <span>·</span>
                        <span>
                          {mem.pinned ? "pinned, never cools" : `half-life ${kind.halfLifeDays}d`}
                        </span>
                        {isCooled ? <span>· cooled out (&lt;32)</span> : null}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <aside className="boot-packet" aria-labelledby="packet-title">
            <div className="boot-packet__head">
              <div>
                <h3 id="packet-title" className="boot-packet__title">
                  Live Boot Packet
                </h3>
                <p className="boot-packet__cmd mono">$ engram boot --story FR27</p>
              </div>
              <span ref={budgetChipRef} className="chip chip--accent mono tabular">
                {packet.usedTokens.toLocaleString("en-US")} / 4,096 tok
              </span>
            </div>

            <div className="packet-budget-bar" aria-hidden="true">
              <span
                ref={budgetFillRef}
                style={{ transform: `scaleX(${budgetRatio.toFixed(4)})` }}
              />
            </div>

            <ol className="packet-list" aria-label="Included in next boot packet">
              {packet.sent.map((row, idx) => (
                <li
                  key={row.id}
                  ref={(el) => {
                    if (el) packetRowRefs.current.set(row.id, el);
                    else packetRowRefs.current.delete(row.id);
                  }}
                  className="packet-row"
                  style={{ "--row-color": heatCssColor(row.heat) } as CSSProperties}
                >
                  <span className="packet-row__rank mono tabular">{idx + 1}</span>
                  <span className="packet-row__dot" aria-hidden="true" />
                  <span className="packet-row__text">{row.text}</span>
                  <span
                    ref={(el) => {
                      if (el) packetHeatRefs.current.set(row.id, el);
                      else packetHeatRefs.current.delete(row.id);
                    }}
                    className="packet-row__heat mono tabular"
                  >
                    {row.heat}
                  </span>
                </li>
              ))}
            </ol>

            <p className="packet-status" role="status">
              {packet.cooled.length === 0
                ? `All ${SAMPLE_MEMORIES.length} memories fit inside the 4,096-token budget.`
                : `${packet.sent.length} of ${SAMPLE_MEMORIES.length} packed hot. ${packet.cooled.length} cooled below 32 (still searchable via engram memory-search).`}
            </p>

            {packet.cooled.length > 0 ? (
              <ul className="packet-cooled" aria-label="Cooled out of boot packet">
                {packet.cooled.map((row) => (
                  <li
                    key={row.id}
                    ref={(el) => {
                      if (el) packetRowRefs.current.set(row.id, el);
                      else packetRowRefs.current.delete(row.id);
                    }}
                    className="packet-row packet-row--cooled"
                    style={{ "--row-color": heatCssColor(row.heat) } as CSSProperties}
                  >
                    <span className="packet-row__rank mono">—</span>
                    <span className="packet-row__dot packet-row__dot--hollow" aria-hidden="true" />
                    <span className="packet-row__text">{row.text}</span>
                    <span
                      ref={(el) => {
                        if (el) packetHeatRefs.current.set(row.id, el);
                        else packetHeatRefs.current.delete(row.id);
                      }}
                      className="packet-row__heat mono tabular"
                    >
                      {row.heat}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </aside>
        </div>
      </div>
    </section>
  );
}
