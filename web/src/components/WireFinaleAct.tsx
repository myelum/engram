/**
 * Act IV — Pull Back & On the Wire (Zoom-Out Finale).
 * Pairs the interactive Engram v1.2 `RequestV1` / stdio MCP (`2025-06-18`) explorer with a
 * refined pure-product local-first quickstart finale and architectural footer.
 */

import { ArrowUp, ArrowUpRight, Check, Copy, Layers, Terminal } from "lucide-react";
import { useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { buildWireSamples, ROADMAPS_ENGRAM_URL, type WireSampleId } from "../lib/showcase-data.ts";
import { InlineCodeText } from "./InlineCodeText.tsx";

type WireFinaleActProps = {
  readonly overview: OverviewPayload | null;
};

const QUICKSTART_CMD = "engram init --root . && engram index --all && engram boot";

/** Renders Act IV: interactive v1.2 wire protocol explorer, quickstart finale, and footer. */
export function WireFinaleAct({ overview }: WireFinaleActProps) {
  const [activeId, setActiveId] = useState<WireSampleId>("boot");
  const [copiedWire, setCopiedWire] = useState(false);
  const [copiedQuickstart, setCopiedQuickstart] = useState(false);

  const samples = buildWireSamples(overview);
  const current = samples.find((s) => s.id === activeId) ?? samples[0];

  async function copyText(text: string, onDone: (flag: boolean) => void) {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      window.setTimeout(() => onDone(false), 1800);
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
                  setCopiedWire(false);
                }}
              >
                {sample.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              if (current) void copyText(current.command, setCopiedWire);
            }}
            aria-label="Copy Engram CLI command"
          >
            {copiedWire ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>{copiedWire ? "Copied" : "Copy command"}</span>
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
          <p className="eyebrow mono">Local-First Quickstart · Single Rust Binary</p>
          <h3 className="finale-cta__title">Zero daemon. Zero cloud. Deterministic memory.</h3>
          <p className="finale-cta__desc">
            Initialize Engram in any Git repository or linked worktree. Snapshots, verified L2
            spans, and <span className="mono">4,096</span>-token boot packets remain sealed inside
            local SQLite.
          </p>
          <div className="finale-quickstart mono">
            <code>$ {QUICKSTART_CMD}</code>
          </div>
        </div>

        <div className="finale-cta__actions">
          <button
            type="button"
            className="btn btn--primary btn--lg"
            onClick={() => void copyText(QUICKSTART_CMD, setCopiedQuickstart)}
          >
            {copiedQuickstart ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            <span>{copiedQuickstart ? "Quickstart copied" : "Copy engram boot"}</span>
          </button>
          <a href="#inside" className="btn btn--ghost btn--lg">
            <Layers size={16} aria-hidden="true" />
            <span>Inspect Architecture</span>
          </a>
          <a href="#orbital-approach" className="btn btn--ghost btn--lg">
            <ArrowUp size={16} aria-hidden="true" />
            <span>Back to top</span>
          </a>
        </div>
      </div>

      <footer className="site-footer">
        <div className="site-footer__brand">
          <span className="site-footer__name">Engram</span>
          <span className="mono site-footer__meta">v1.2 · Local-First Project Memory</span>
        </div>
        <div className="site-footer__links">
          <a href="#evolution">Evolution</a>
          <a href="#inside">Architecture</a>
          <a href="#cooling">Cooling</a>
          <a href="#benchmarks">Benchmarks</a>
          <a href="#wire">On the wire</a>
          <a href={ROADMAPS_ENGRAM_URL} target="_blank" rel="noopener noreferrer">
            Roadmap <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </footer>
    </section>
  );
}
