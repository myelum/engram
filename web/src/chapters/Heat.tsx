/** Scroll is time: memories cool on their own half-lives and drop out of the boot packet. */

import { useCallback, useEffect, useRef, useState } from "react";
import { HalfLife, HEAT_DAYS } from "../charts/HalfLife.tsx";
import { Heading } from "../components/Heading.tsx";
import { useFlip } from "../hooks/useFlip.ts";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { useScrubbed } from "../hooks/useScrubbed.ts";
import { formatNumber } from "../lib/format.ts";
import {
  buildBootPacket,
  heatCssColor,
  MEMORY_KINDS,
  type RankedMemory,
  SAMPLE_MEMORIES,
} from "../lib/heat-model.ts";
import { ramp } from "../lib/progress.ts";
import { stageStore } from "../stage/store.ts";

function Memory({ memory, cooled }: { readonly memory: RankedMemory; readonly cooled: boolean }) {
  const color = cooled ? "var(--heat-0)" : heatCssColor(memory.heat);
  return (
    <li data-flip={memory.id} data-cooled={cooled}>
      <span
        className="memory-bar"
        style={{ background: color, transform: `scaleY(${Math.max(0.12, memory.heat / 1000)})` }}
      />
      <span className="memory-text">{memory.text}</span>
      <span className="memory-meta">
        <span className="memory-kind">
          {memory.pinned ? "Pinned invariant" : MEMORY_KINDS[memory.kind].label}
        </span>
        <span className="num">heat {memory.heat}</span>
      </span>
    </li>
  );
}

/** Layouts where the chapter flows as a page instead of pinning (see `stories.css`). */
const FLOWING = "(max-width: 899px), (max-height: 599px)";

export function Heat() {
  const ref = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scrollDay = useScrubbed(
    ref,
    useCallback((local: number) => Math.round(HEAT_DAYS * ramp(local, 0.12, 0.9) ** 1.6), []),
  );
  const [manual, setManual] = useState<{ readonly day: number; readonly at: number } | null>(null);
  const flowing = useMediaQuery(FLOWING);
  // In a flowing page, reaching the list takes scrolling, so a hand-picked day stays.
  const day = manual && (flowing || Math.abs(manual.at - scrollDay) < 3) ? manual.day : scrollDay;
  const packet = buildBootPacket(SAMPLE_MEMORIES, day);
  useFlip(list, [...packet.sent, ...packet.cooled].map((m) => m.id).join());

  useEffect(() => {
    stageStore.set({ heatDay: day });
  }, [day]);

  return (
    <section
      ref={ref}
      id="heat"
      data-scene="heat"
      className="scene heat"
      aria-labelledby="heat-title"
    >
      <div className="stick">
        <div className="copy">
          <Heading id="heat-title" text="Memories cool. Rules don’t." />
          <p className="lead">
            Each kind of memory loses half its heat on its own schedule. Below heat 32 it leaves the
            boot packet, and search still finds it. Pinned invariants never cool.
          </p>
          <div className="day">
            <output className="day-number num" htmlFor="day">
              Day {day}
            </output>
            <label htmlFor="day" className="sr-only">
              Days since the memories were written
            </label>
            <input
              id="day"
              type="range"
              min={0}
              max={HEAT_DAYS}
              value={day}
              aria-valuetext={`Day ${day}`}
              onChange={(event) => setManual({ day: Number(event.target.value), at: scrollDay })}
            />
          </div>
          <HalfLife day={day} />
        </div>
        <div ref={list} className="panel packet-list">
          <h3>The next session reads</h3>
          <p className="note num">
            {formatNumber(packet.usedTokens)} of {formatNumber(packet.budgetTokens)} tokens, example
            memories
          </p>
          <ul>
            {packet.sent.map((memory) => (
              <Memory key={memory.id} memory={memory} cooled={false} />
            ))}
            {packet.cooled.map((memory) => (
              <Memory key={memory.id} memory={memory} cooled />
            ))}
          </ul>
          <p className="note" role="status">
            {packet.cooled.length === 0
              ? "Everything is still warm enough to be sent."
              : `${packet.cooled.length} cooled out of boot, still found by memory-search.`}
          </p>
        </div>
      </div>
    </section>
  );
}
