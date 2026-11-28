/**
 * Act IV — Pull Back & On the Wire (Zoom-Out Finale).
 * Pairs the interactive Engram v1.2 `RequestV1` / stdio MCP (`2025-06-18`) explorer with a
 * dignified closing CTA linking to Cockpit Mission Control and the Engram Roadmap.
 */

import { ArrowUpRight, Check, Copy, Map as MapIcon, Terminal } from "lucide-react";
import { useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import {
  buildWireSamples,
  COCKPIT_MISSION_CONTROL_URL,
  ROADMAPS_ENGRAM_URL,
  type WireSampleId,
} from "../lib/showcase-data.ts";
import { InlineCodeText } from "./InlineCodeText.tsx";

type WireFinaleActProps = {
  readonly overview: OverviewPayload | null;
};

/** Renders Act IV: interactive v1.2 wire protocol explorer, closing CTA, and footer. */
export function WireFinaleAct({ overview }: WireFinaleActProps) {
  const [activeId, setActiveId] = useState<WireSampleId>("boot");
  const [copied, setCopied] = useState(false);

  const samples = buildWireSamples(overview);
  const current = samples.find((s) => s.id === activeId) ?? samples[0];

  async function copyCommand() {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted headless contexts.
    }
  }

  return (
    <section id="wire" className="act-section act-finale" aria-labelledby="wire-heading">
      <header className="section-head">
        <div>
          <p className="eyebrow mono">Act IV · Pull Back &amp; On the Wire</p>
          <h2 id="wire-heading" className="act-heading">
            One strict contract across every harness.
          </h2>
        </div>
        <p className="section-lead">
          Claude Code, Codex, Pi, and Antigravity speak the exact same deterministic{" "}
          <span className="mono">RequestV1</span> envelope over CLI or stdio MCP (
          <span className="mono">2025-06-18</span>) — canonical JSON, hard token ceilings, zero
          harness coupling inside the Rust engine.
        </p>
      </header>

      <div className="wire-deck glass-panel">
        <div className="wire-bar">
          <div className="wire-tabs" role="tablist" aria-label="Engram v1.2 CLI and MCP operations">
            {samples.map((sample) => (
              <button
                key={sample.id}
                type="button"
                role="tab"
                aria-selected={sample.id === activeId}
                className={`wire-tab mono ${sample.id === activeId ? "wire-tab--active" : ""}`}
                onClick={() => {
                  setActiveId(sample.id);
                  setCopied(false);
                }}
              >
                {sample.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void copyCommand()}
            aria-label="Copy Engram CLI command"
          >
            {copied ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy command"}</span>
          </button>
        </div>

        {current ? (
          <div className="wire-grid">
            <div className="wire-pane">
              <span className="chip chip--accent mono">
                <Terminal size={13} aria-hidden="true" />
                <span>{current.transport}</span>
              </span>

              <div className="wire-command mono">
                <code>$ {current.command}</code>
              </div>

              <p className="wire-note">
                <InlineCodeText text={current.note} />
              </p>

              <div className="wire-badges">
                {current.badges.map((badge) => (
                  <span key={badge} className="chip mono">
                    {badge}
                  </span>
                ))}
              </div>
            </div>

            <div className="wire-pane wire-pane--json">
              <span className="mono micro-demo__label">Live Hydrated Envelope · RequestV1</span>
              <pre className="wire-json mono">
                <code>{current.envelope}</code>
              </pre>
            </div>
          </div>
        ) : null}
      </div>

      <div className="finale-cta glass-panel">
        <div className="finale-cta__copy">
          <p className="eyebrow mono">Live Fleet Control Plane</p>
          <h3 className="finale-cta__title">Ready to inspect live agent runs?</h3>
          <p className="finale-cta__desc">
            Private Mission Control — active story claims, DAG blockers, handoff diffs, and live
            heartbeats — now lives inside Cockpit behind Keyring.
          </p>
        </div>

        <div className="finale-cta__actions">
          <a
            href={COCKPIT_MISSION_CONTROL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn--primary btn--lg"
          >
            <span>Open Cockpit Mission Control</span>
            <ArrowUpRight size={17} aria-hidden="true" />
          </a>
          <a
            href={ROADMAPS_ENGRAM_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn--ghost btn--lg"
          >
            <MapIcon size={16} aria-hidden="true" />
            <span>Engram Roadmap</span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
      </div>

      <footer className="site-footer">
        <div className="site-footer__brand">
          <span className="site-footer__name">Engram</span>
          <span className="mono site-footer__meta">v1.2 · Local-First Project Memory</span>
        </div>
        <div className="site-footer__links">
          <a href={COCKPIT_MISSION_CONTROL_URL} target="_blank" rel="noopener noreferrer">
            Mission Control <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <a href={ROADMAPS_ENGRAM_URL} target="_blank" rel="noopener noreferrer">
            Engram Roadmap <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </footer>
    </section>
  );
}
