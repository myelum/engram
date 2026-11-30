/** Fenced leases, as four steps: a dead agent's late write is refused. */

import { useCallback, useEffect, useRef, useState } from "react";
import { Heading } from "../components/Heading.tsx";
import { useScrubbed } from "../hooks/useScrubbed.ts";
import { ramp } from "../lib/progress.ts";
import { stageStore } from "../stage/store.ts";

const STEPS = [
  {
    title: "Agent A claims story S42",
    detail: "The claim carries fence 81. Heartbeats keep it alive.",
  },
  {
    title: "A stops answering",
    detail: "Ninety seconds after its last heartbeat the claim is stale.",
  },
  { title: "Agent B claims S42", detail: "B gets fence 94. The story is B’s now." },
  { title: "A returns late", detail: "Fence 81 is old. Engram refuses it with lease_lost." },
] as const;

export function Leases() {
  const ref = useRef<HTMLElement>(null);
  const scrolled = useScrubbed(
    ref,
    useCallback((local: number) => Math.min(3, Math.floor(ramp(local, 0.1, 0.9) * 4)), []),
  );
  const [manual, setManual] = useState<{ readonly step: number; readonly at: number } | null>(null);
  const step = manual && manual.at === scrolled ? manual.step : scrolled;

  useEffect(() => {
    stageStore.set({ leaseStep: step });
  }, [step]);

  return (
    <section
      ref={ref}
      id="leases"
      data-scene="leases"
      className="scene leases"
      aria-labelledby="leases-title"
    >
      <div className="stick">
        <div className="copy">
          <Heading id="leases-title" text="A dead agent can’t overwrite a live one." />
          <ol className="steps">
            {STEPS.map((item, i) => (
              <li key={item.title} data-state={i === step ? "now" : i < step ? "done" : "next"}>
                <button
                  type="button"
                  onClick={() => setManual({ step: i, at: scrolled })}
                  aria-current={i === step ? "step" : undefined}
                >
                  <span className="step-number num">{i + 1}</span>
                  <span>
                    <strong>{item.title}</strong>
                    <span className="step-detail">{item.detail}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
