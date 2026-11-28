/** Engram overview pairs a memory-trace study with live ledger measurements. */
import { ArrowDown, ArrowUpRight, Fingerprint } from "lucide-react";
import type { OverviewPayload } from "../../server/types.ts";
import { ArchitectureShowcase } from "../components/ArchitectureShowcase.tsx";
import { MemoryJourney } from "../components/MemoryJourney.tsx";
import { MerkleLatticeCanvas } from "../components/MerkleLatticeCanvas.tsx";
import { WirePreview } from "../components/WirePreview.tsx";
import { formatNumber } from "../lib/format.ts";

type Props = {
  readonly overview: OverviewPayload | null;
  readonly onOpenMissionControl: () => void;
};

/** Renders the public overview and links into the selected project's console. */
export function LandingPage({ overview, onOpenMissionControl }: Props) {
  const totals = overview?.totals;
  const readings = [
    ["Project ledgers", totals?.projects],
    ["Indexed symbols", totals?.indexedSymbols],
    ["Tracked stories", totals?.stories],
    ["Active claims", totals?.activeClaims],
  ] as const;
  return (
    <main className="landing">
      <section className="atlas-hero">
        <div className="atlas-copy">
          <p className="section__kicker">
            <Fingerprint size={17} /> Local-first project memory
          </p>
          <h1>
            Engram<span className="matrix-period">.</span>
          </h1>
          <p className="atlas-lead">
            A shared memory for coding agents. Pick up the decisions, dependencies and code
            references your last session left behind.
          </p>
          <div className="atlas-actions">
            <a
              href="/tickets"
              className="btn btn--primary"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onOpenMissionControl();
              }}
            >
              Mission control <ArrowUpRight size={18} />
            </a>
            <a href="#memory-journey" className="atlas-link">
              Follow a memory <ArrowDown size={15} />
            </a>
          </div>
        </div>
        <figure className="memory-plate">
          <div className="plate-field">
            <MerkleLatticeCanvas
              ready={totals?.ready ?? 0}
              doing={totals?.doing ?? 0}
              blocked={totals?.blocked ?? 0}
              done={totals?.done ?? 0}
            />
          </div>
          <figcaption>
            <span>Story matrix</span>
            <span>{totals ? `${formatNumber(totals.stories)} stories` : "Awaiting ledger"}</span>
            {totals && (
              <a href="/tickets?stage=blocked">
                {formatNumber(totals.blocked)} blocked <ArrowUpRight size={13} />
              </a>
            )}
          </figcaption>
        </figure>
      </section>
      <dl className="ledger-readings" aria-label="Ledger telemetry">
        {readings.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value == null ? "—" : formatNumber(value)}</dd>
          </div>
        ))}
      </dl>
      <MemoryJourney />
      <ArchitectureShowcase overview={overview} />
      <WirePreview overview={overview} />
      <footer className="atlas-footer">
        <span>Engram</span>
        <a href="/tickets">
          Explore mission control <ArrowUpRight size={16} />
        </a>
      </footer>
    </main>
  );
}
