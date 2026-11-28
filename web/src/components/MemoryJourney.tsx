/** Scroll-linked walkthrough of the ledger, verified recall and session boot. */
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion.ts";
import { paintMemoryTrace } from "../lib/memory-trace.ts";
import "../styles/journey.css";

const chapters = [
  {
    label: "Record",
    command: "engram commit",
    title: "Seal the snapshot.",
    body: "A decision joins the project ledger. The snapshot links memories, tickets and dependencies under a single content hash.",
    diagram: "Merkle tree",
    caption: "Revisions → buckets → snapshot",
  },
  {
    label: "Recall",
    command: "engram recall",
    title: "Find the source.",
    body: "When an agent needs a code reference, Engram locates the symbol and checks the current file before returning the matching lines.",
    diagram: "Verified source span",
    caption: "Symbol → blob check → code span",
  },
  {
    label: "Resume",
    command: "engram boot",
    title: "Carry it forward.",
    body: "A fresh session loads the highest-ranked memories and ready work in a compact boot packet. The latest handoff tells the agent where to pick up.",
    diagram: "Session context",
    caption: "Pinned memories · ready work · handoff",
  },
] as const;

/** Direct chapter controls stay available for keyboard use, shorter screens and reduced motion. */
export function MemoryJourney() {
  const reduced = useReducedMotion();
  const section = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const trigger = useRef<ScrollTrigger | null>(null);
  const current = useRef(0);
  const [active, setActive] = useState(0);
  const selected = chapters[active] ?? chapters[0];
  useEffect(() => {
    const el = section.current,
      plate = canvas.current;
    if (!el || !plate) return;
    const paint = (value: number) => {
      current.current = value;
      paintMemoryTrace(plate, value);
      setActive(Math.round(value));
      meter.current?.style.setProperty("--trace", String(value / 2));
    };
    const resize = new ResizeObserver(() => paintMemoryTrace(plate, current.current));
    resize.observe(plate);
    paint(current.current);
    const compact = matchMedia("(max-height:560px)");
    const setup = () => {
      trigger.current?.kill();
      trigger.current = null;
      if (reduced || compact.matches) return;
      trigger.current = ScrollTrigger.create({
        trigger: el,
        start: () => `top ${getComputedStyle(el).getPropertyValue("--journey-top").trim()}`,
        end: () => `+=${el.offsetHeight - (el.firstElementChild?.clientHeight ?? 0)}`,
        onUpdate: (self) => paint(self.progress * 2),
        onRefresh: (self) => paint(self.progress * 2),
      });
    };
    setup();
    compact.addEventListener("change", setup);
    return () => {
      compact.removeEventListener("change", setup);
      trigger.current?.kill();
      trigger.current = null;
      resize.disconnect();
    };
  }, [reduced]);
  function choose(index: number) {
    const st = trigger.current;
    if (st) {
      window.scrollTo({ top: st.start + ((st.end - st.start) * index) / 2, behavior: "instant" });
      ScrollTrigger.update();
    } else if (canvas.current) {
      current.current = index;
      paintMemoryTrace(canvas.current, index);
      setActive(index);
      meter.current?.style.setProperty("--trace", String(index / 2));
    }
  }
  return (
    <section ref={section} id="memory-journey" className="journey" aria-labelledby="journey-title">
      <div className="journey-sticky">
        <header className="journey-head">
          <div>
            <p className="section__kicker">Memory lifecycle</p>
            <h2 id="journey-title">Follow a memory.</h2>
          </div>
          <nav aria-label="Memory chapters">
            {chapters.map((ch, i) => (
              <button
                type="button"
                key={ch.label}
                aria-pressed={i === active}
                onClick={() => choose(i)}
              >
                {ch.label}
              </button>
            ))}
          </nav>
        </header>
        <div className="journey-layout">
          <div className="journey-copy">
            <code>$ {selected.command}</code>
            <h3>{selected.title}</h3>
            <p>{selected.body}</p>
          </div>
          <figure className="journey-art">
            <figcaption>
              <b>{selected.diagram}</b>
              <span>{active + 1} / 3</span>
            </figcaption>
            <canvas ref={canvas} role="img" aria-label={selected.diagram} />
            <p>{selected.caption}</p>
          </figure>
        </div>
        <div className="journey-meter" ref={meter} aria-hidden="true">
          <i />
        </div>
      </div>
      <div className="journey-runway" aria-hidden="true" />
    </section>
  );
}
