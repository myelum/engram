/**
 * Floating matte obsidian/alabaster navigation bar with brand mark, act jump links,
 * live telemetry indicator, theme toggle, and Wire Spec anchor.
 */

import { Fingerprint, Moon, Sun, Terminal } from "lucide-react";
import type { ResolvedTheme } from "../hooks/useTheme.ts";

type TopNavProps = {
  readonly isLive: boolean;
  readonly theme: ResolvedTheme;
  readonly onToggleTheme: () => void;
};

/** Persistent minimal top bar anchoring navigation across all 4 showcase acts. */
export function TopNav({ isLive, theme, onToggleTheme }: TopNavProps) {
  return (
    <header className="top-nav">
      <div className="top-nav__inner">
        <a href="#orbital-approach" className="brand-link" aria-label="Engram top">
          <span className="brand-mark" aria-hidden="true">
            <Fingerprint size={20} strokeWidth={1.75} />
          </span>
          <span className="brand-name">Engram</span>
          <span className="brand-version mono">v1.2</span>
        </a>

        <nav className="nav-acts" aria-label="Showcase acts">
          <a href="#evolution" className="nav-act-link">
            Evolution
          </a>
          <a href="#inside" className="nav-act-link">
            Inside
          </a>
          <a href="#cooling" className="nav-act-link">
            Cooling
          </a>
          <a href="#benchmarks" className="nav-act-link">
            Benchmarks
          </a>
          <a href="#wire" className="nav-act-link">
            On the wire
          </a>
        </nav>

        <div className="nav-actions">
          <output
            className="nav-status-pill mono"
            title={isLive ? "Live ledger telemetry" : "Engram v1.2"}
          >
            <span
              className={`nav-status-dot ${isLive ? "nav-status-dot--live" : ""}`}
              aria-hidden="true"
            />
            <span>{isLive ? "LIVE" : "v1.2"}</span>
          </output>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            {theme === "dark" ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>

          <a href="#wire" className="btn btn--nav">
            <Terminal size={13} aria-hidden="true" />
            <span>Wire Spec</span>
          </a>
        </div>
      </div>
    </header>
  );
}
