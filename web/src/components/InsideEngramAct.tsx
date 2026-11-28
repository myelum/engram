/**
 * Act III-A — Inside the Engram (Interactive 4-Chamber Spatial Portal & Zoom-In Inspector).
 * Lets visitors click to dive into any of Engram's 4 architectural chambers with synchronized
 * 3D WebGL camera zoom-in / zoom-out transitions and interactive mechanical demonstrations.
 */

import { ArrowLeft, ArrowRight, Cpu, Database, FileCode2, ShieldCheck } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import type { SceneDirector } from "../lib/cortex-engine.ts";
import { formatBytes, formatNumber } from "../lib/format.ts";
import { type ChamberId, ENGRAM_CHAMBERS } from "../lib/showcase-data.ts";
import { ChamberDemo } from "./ChamberDemos.tsx";
import { InlineCodeText } from "./InlineCodeText.tsx";

type InsideEngramActProps = {
  readonly overview: OverviewPayload | null;
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly onStaticSceneChange: () => void;
};

function renderChamberIcon(id: ChamberId) {
  switch (id) {
    case "l1-ledger":
      return <Database size={18} aria-hidden="true" />;
    case "l2-recall":
      return <FileCode2 size={18} aria-hidden="true" />;
    case "fenced-leases":
      return <ShieldCheck size={18} aria-hidden="true" />;
    case "session-handoffs":
      return <Cpu size={18} aria-hidden="true" />;
  }
}

/** Renders the 4 interactive Engram chambers and zoom-in architectural inspection deck. */
export function InsideEngramAct({
  overview,
  directorRef,
  reducedMotion,
  onStaticSceneChange,
}: InsideEngramActProps) {
  const [enteredChamber, setEnteredChamber] = useState<ChamberId | null>(null);

  const totals = overview?.totals;
  const ledgerSize =
    totals && totals.ledgerBytes > 0 ? formatBytes(totals.ledgerBytes) : "1,000 KiB";
  const cacheSize = totals && totals.cacheBytes > 0 ? formatBytes(totals.cacheBytes) : "53.3 MiB";
  const symbolCount =
    totals && totals.indexedSymbols > 0 ? formatNumber(totals.indexedSymbols) : "73,303";
  const activeClaims = totals ? formatNumber(totals.activeClaims) : "0";
  const openHandoffs = totals ? formatNumber(totals.openHandoffs) : "1";

  const chamberMetric: Readonly<Record<ChamberId, string>> = {
    "l1-ledger": `${ledgerSize} engram.db · 32 CAS buckets`,
    "l2-recall": `${cacheSize} v3 cache · ${symbolCount} symbols`,
    "fenced-leases": `${activeClaims} live leases · epoch-fenced`,
    "session-handoffs": `${openHandoffs} open handoff · 4,096 tok boot`,
  };

  function enterChamber(id: ChamberId) {
    setEnteredChamber(id);
    directorRef.current.activeChamber = id;
    directorRef.current.act = "inside";
    if (reducedMotion) onStaticSceneChange();
  }

  function exitChamber() {
    setEnteredChamber(null);
    directorRef.current.activeChamber = null;
    if (reducedMotion) onStaticSceneChange();
  }

  useEffect(() => {
    if (!enteredChamber) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setEnteredChamber(null);
        directorRef.current.activeChamber = null;
        if (reducedMotion) onStaticSceneChange();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enteredChamber, directorRef, reducedMotion, onStaticSceneChange]);

  const activeSpec = ENGRAM_CHAMBERS.find((c) => c.id === enteredChamber) ?? null;

  return (
    <section id="inside" className="act-section act-inside" aria-labelledby="inside-heading">
      <header className="section-head">
        <div>
          <p className="eyebrow mono">Act III · Inside the Engram</p>
          <h2 id="inside-heading" className="act-heading">
            Four chambers. Zero blind guesses.
          </h2>
        </div>
        <p className="section-lead">
          You are now inside the Engram Cortex. Click any chamber to zoom deeper into its geometry,
          invariants, and live mechanical proof — press <kbd className="kbd mono">Esc</kbd> or zoom
          out at any time.
        </p>
      </header>

      {activeSpec === null ? (
        <div className="chambers-grid">
          {ENGRAM_CHAMBERS.map((chamber) => (
            <article key={chamber.id} className="chamber-card glass-panel">
              <div className="chamber-card__top">
                <span className="chamber-card__icon">{renderChamberIcon(chamber.id)}</span>
                <span className="chamber-card__code mono">{chamber.code}</span>
              </div>
              <h3 className="chamber-card__title">{chamber.title}</h3>
              <p className="chamber-card__tagline">{chamber.tagline}</p>
              <p className="chamber-card__metric mono">{chamberMetric[chamber.id]}</p>
              <button
                type="button"
                className="btn btn--enter"
                onClick={() => enterChamber(chamber.id)}
              >
                <span>Enter chamber</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </article>
          ))}
        </div>
      ) : (
        <section className="chamber-zoom glass-panel" aria-label={`${activeSpec.title} interior`}>
          <div className="chamber-zoom__bar">
            <button type="button" className="btn btn--ghost btn--sm" onClick={exitChamber}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Zoom out to chambers</span>
            </button>

            <div className="chamber-switcher" role="tablist" aria-label="Switch Engram chamber">
              {ENGRAM_CHAMBERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={item.id === activeSpec.id}
                  className={`chamber-switch ${item.id === activeSpec.id ? "chamber-switch--active" : ""}`}
                  onClick={() => enterChamber(item.id)}
                >
                  {item.shortTitle}
                </button>
              ))}
            </div>
          </div>

          <div className="chamber-zoom__header">
            <div>
              <span className="chip chip--accent mono">
                {activeSpec.code} · {activeSpec.geometryHint}
              </span>
              <h3 className="chamber-zoom__title">{activeSpec.title}</h3>
              <p className="chamber-zoom__tagline">{activeSpec.tagline}</p>
            </div>
            <span className="chip mono">{chamberMetric[activeSpec.id]}</span>
          </div>

          <div className="chamber-zoom__body">
            <div className="chamber-zoom__left">
              <ChamberDemo chamberId={activeSpec.id} />

              <ul className="invariants-list">
                {activeSpec.invariants.map((line) => (
                  <li key={line}>
                    <span className="invariants-list__dot" aria-hidden="true" />
                    <span>
                      <InlineCodeText text={line} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="chamber-zoom__spec">
              <span className="mono micro-demo__label">Storage &amp; Verification Invariant</span>
              <pre className="spec-code mono">
                <code>{activeSpec.schema}</code>
              </pre>
            </div>
          </div>
        </section>
      )}
    </section>
  );
}
