/**
 * Act I — Orbital Approach (Hero & Portal).
 * Pairs monumental editorial typography and live safe aggregate telemetry over the
 * full-bleed 3D breathing Engram Cortex, launching into a smooth zoom-in dive.
 */

import { ArrowDown, ArrowUpRight, Fingerprint } from "lucide-react";
import type { OverviewPayload } from "../../server/types.ts";
import { formatBucharestTime, formatNumber } from "../lib/format.ts";
import { COCKPIT_MISSION_CONTROL_URL } from "../lib/showcase-data.ts";

type HeroActProps = {
  readonly overview: OverviewPayload | null;
  readonly isLive: boolean;
  readonly onEnterEngram: () => void;
};

/** Renders Act I: Orbital Approach hero, primary dive portal CTA, and live telemetry ribbon. */
export function HeroAct({ overview, isLive, onEnterEngram }: HeroActProps) {
  const totals = overview?.totals;
  const hasRealData = totals !== undefined && totals.projects > 0;

  const ledgersValue = hasRealData ? formatNumber(totals.projects) : "1";
  const symbolsValue = hasRealData ? formatNumber(totals.indexedSymbols) : "73,303";
  const storiesValue = hasRealData ? formatNumber(totals.stories) : "179";
  const claimsValue = hasRealData ? formatNumber(totals.activeClaims) : "0";
  const headHash = overview?.latestSnapshotShort ?? "deb93e0d";
  const syncClock = overview?.serverTime
    ? `${formatBucharestTime(overview.serverTime)} EET`
    : "Local SQLite";

  const metrics: readonly {
    readonly label: string;
    readonly value: string;
    readonly mono?: boolean;
  }[] = [
    { label: "Project ledgers", value: ledgersValue },
    { label: "Indexed symbols", value: symbolsValue },
    { label: "Tracked stories", value: storiesValue },
    { label: "Active claims", value: claimsValue },
    { label: "Merkle HEAD", value: headHash, mono: true },
  ];

  return (
    <section id="orbital-approach" className="act-hero" aria-labelledby="hero-title">
      <div className="act-hero__inner">
        <div className="hero-editorial">
          <div className="hero-eyebrow mono">
            <Fingerprint size={14} aria-hidden="true" />
            <span>Act I · Orbital Approach</span>
            <span className="hero-eyebrow__sep" aria-hidden="true">
              /
            </span>
            <span>{isLive ? `HEAD ${headHash} · ${syncClock}` : "SHA-256 Merkle Engine"}</span>
          </div>

          <h1 id="hero-title" className="hero-title">
            Engram<span className="hero-period">.</span>
          </h1>

          <p className="hero-lead">
            Where coding agents remember. Deterministic project memory, verified tree-sitter recall,
            and epoch-fenced continuity — sealed inside local SQLite with zero daemon and zero
            cloud.
          </p>

          <div className="hero-actions">
            <button type="button" className="btn btn--primary btn--lg" onClick={onEnterEngram}>
              <span>Enter the Engram</span>
              <ArrowDown size={17} aria-hidden="true" />
            </button>

            <a
              href={COCKPIT_MISSION_CONTROL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn--ghost btn--lg"
            >
              <span>Mission Control</span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        </div>

        <aside className="hero-orbit-caption" aria-hidden="true">
          <div className="orbit-badge mono">
            <span className="orbit-badge__dot" />
            <span>ENGRAM CORTEX · 32 CAS BUCKETS</span>
          </div>
          <p className="orbit-hint mono">Scroll to dive through the outer shell</p>
        </aside>
      </div>

      <dl className="telemetry-strip" aria-label="Live Engram aggregate telemetry">
        {metrics.map((metric) => (
          <div key={metric.label} className="telemetry-cell">
            <dt>{metric.label}</dt>
            <dd className={metric.mono ? "mono tabular" : "tabular"}>{metric.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
