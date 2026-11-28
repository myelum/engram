/**
 * Act III-B — "Where Memory Cools": Interactive Memory Cooling & 4,096-Token Boot Packer.
 * Driven by Engram's exact 256-step integer half-life heat model (`1000 -> 140 -> 0`).
 * Synchronizes cooling typography weight, color temperature, Web Animations API FLIP boot packet
 * reordering, and live 3D Three.js particle temperature/buoyancy in real time.
 */

import { Flame, Pause, Pin, Play } from "lucide-react";
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { SceneDirector } from "../lib/cortex-engine.ts";
import {
  BOOT_BUDGET_TOKENS,
  buildBootPacket,
  computeHeatAtDay,
  HEAT_FLOOR,
  heatCssColor,
  heatTypography,
  MAX_SIM_DAY,
  MEMORY_KINDS,
  SAMPLE_MEMORIES,
} from "../lib/heat-model.ts";

type CoolingSimulatorProps = {
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly onStaticSceneChange: () => void;
};

const DAY_PRESETS = [0, 7, 21, 60] as const;
const PLAY_DURATION_MS = 8500;

/** Renders the live Day 0..60 cooling memory field & FLIP-reordering 4,096-token boot packet. */
export function CoolingSimulator({
  directorRef,
  reducedMotion,
  onStaticSceneChange,
}: CoolingSimulatorProps) {
  const [day, setDay] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const rowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const prevTopsRef = useRef<Map<string, number>>(new Map());
  const playRafRef = useRef<number>(0);

  const packet = buildBootPacket(SAMPLE_MEMORIES, day, BOOT_BUDGET_TOKENS);
  const orderSignature = `${packet.sent.map((r) => r.id).join(",")}|${packet.cooled.map((r) => r.id).join(",")}`;
  const lastOrderRef = useRef(orderSignature);

  // Push current Day directly into the 3D WebGL SceneDirector
  useEffect(() => {
    directorRef.current.coolingDay = day;
    if (reducedMotion) onStaticSceneChange();
  }, [day, directorRef, reducedMotion, onStaticSceneChange]);

  // Smooth Web Animations API FLIP when boot packet order changes
  useLayoutEffect(() => {
    const nextTops = new Map<string, number>();
    for (const [id, el] of rowRefs.current) {
      nextTops.set(id, el.getBoundingClientRect().top);
    }

    if (!reducedMotion && orderSignature !== lastOrderRef.current) {
      for (const [id, el] of rowRefs.current) {
        const before = prevTopsRef.current.get(id);
        const after = nextTops.get(id);
        if (before === undefined || after === undefined) continue;
        const deltaY = before - after;
        if (Math.abs(deltaY) > 1.5) {
          el.animate([{ transform: `translateY(${deltaY}px)` }, { transform: "translateY(0)" }], {
            duration: 380,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          });
        }
      }
    }

    lastOrderRef.current = orderSignature;
    prevTopsRef.current = nextTops;
  }, [orderSignature, reducedMotion]);

  // Playback loop (`Let time pass`)
  useEffect(() => {
    if (!isPlaying) return;
    const startDay = day >= MAX_SIM_DAY ? 0 : day;
    const startedAt = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const progress = Math.min(1, elapsed / PLAY_DURATION_MS);
      const nextDay = Math.round(startDay + (MAX_SIM_DAY - startDay) * progress);
      setDay(nextDay);
      if (nextDay >= MAX_SIM_DAY || progress >= 1) {
        setIsPlaying(false);
        return;
      }
      playRafRef.current = window.requestAnimationFrame(tick);
    };

    playRafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (playRafRef.current) window.cancelAnimationFrame(playRafRef.current);
    };
  }, [isPlaying]);

  function setDayManual(next: number) {
    setIsPlaying(false);
    setDay(Math.max(0, Math.min(MAX_SIM_DAY, next)));
  }

  const budgetPct = Math.min(100, Math.round((packet.usedTokens / packet.budgetTokens) * 100));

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
          <div className="cooling-day-readout">
            <span className="cooling-day-label">Day</span>
            <output htmlFor="cooling-day-slider" className="cooling-day-value tabular">
              {day}
            </output>
            <span className="cooling-day-cap mono">/ {MAX_SIM_DAY}</span>
          </div>

          <div className="cooling-slider-wrap">
            <label htmlFor="cooling-day-slider" className="sr-only">
              Simulated days elapsed from 0 to {MAX_SIM_DAY}
            </label>
            <input
              id="cooling-day-slider"
              type="range"
              className="thermal-slider"
              min={0}
              max={MAX_SIM_DAY}
              step={1}
              value={day}
              aria-valuetext={`Day ${day} of ${MAX_SIM_DAY}`}
              onChange={(event) => setDayManual(Number(event.target.value))}
            />
            <fieldset className="cooling-presets">
              <legend className="sr-only">Jump to simulated day</legend>
              {DAY_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`preset-chip mono ${day === preset ? "preset-chip--active" : ""}`}
                  onClick={() => setDayManual(preset)}
                >
                  Day {preset}
                </button>
              ))}
            </fieldset>
          </div>

          <button
            type="button"
            className="btn btn--primary btn--sm cooling-play-btn"
            onClick={() => {
              if (!isPlaying && day >= MAX_SIM_DAY) setDay(0);
              setIsPlaying((prev) => !prev);
            }}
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

        <div className="cooling-columns">
          <div className="memory-field">
            <div className="column-head mono">
              <span>Memory ledger · {SAMPLE_MEMORIES.length} entries</span>
              <span>Mean heat {packet.averageHeat}</span>
            </div>

            <ul className="memory-list" aria-label="Simulated Engram memories">
              {SAMPLE_MEMORIES.map((mem) => {
                const heat = computeHeatAtDay(mem, day);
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
                      <span>{heat}</span>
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
              <span className="chip chip--accent mono tabular">
                {packet.usedTokens.toLocaleString("en-US")} / 4,096 tok
              </span>
            </div>

            <div className="packet-budget-bar" aria-hidden="true">
              <span style={{ width: `${budgetPct}%` }} />
            </div>

            <ol className="packet-list" aria-label="Included in next boot packet">
              {packet.sent.map((row, idx) => (
                <li
                  key={row.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(row.id, el);
                    else rowRefs.current.delete(row.id);
                  }}
                  className="packet-row"
                  style={{ "--row-color": heatCssColor(row.heat) } as CSSProperties}
                >
                  <span className="packet-row__rank mono tabular">{idx + 1}</span>
                  <span className="packet-row__dot" aria-hidden="true" />
                  <span className="packet-row__text">{row.text}</span>
                  <span className="packet-row__heat mono tabular">{row.heat}</span>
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
                      if (el) rowRefs.current.set(row.id, el);
                      else rowRefs.current.delete(row.id);
                    }}
                    className="packet-row packet-row--cooled"
                    style={{ "--row-color": heatCssColor(row.heat) } as CSSProperties}
                  >
                    <span className="packet-row__rank mono">—</span>
                    <span className="packet-row__dot packet-row__dot--hollow" aria-hidden="true" />
                    <span className="packet-row__text">{row.text}</span>
                    <span className="packet-row__heat mono tabular">{row.heat}</span>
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
