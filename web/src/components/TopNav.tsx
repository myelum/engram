/**
 * Floating obsidian/mineral glass navigation bar with brand mark, act jump links,
 * theme toggle, live telemetry badge, and outbound Cockpit Mission Control link.
 */

import { ArrowUpRight, Fingerprint, Moon, Sun } from "lucide-react";
import type { ResolvedTheme } from "../hooks/useTheme.ts";
import { COCKPIT_MISSION_CONTROL_URL } from "../lib/showcase-data.ts";

type TopNavProps = {
  readonly isGateway: boolean;
  readonly isLive: boolean;
  readonly theme: ResolvedTheme;
  readonly onToggleTheme: () => void;
  readonly onReturnHome: () => void;
};

/** Persistent minimal top bar anchoring navigation across all 4 acts and `/tickets`. */
export function TopNav({ isGateway, isLive, theme, onToggleTheme, onReturnHome }: TopNavProps) {
  return (
    <header className="top-nav">
      <div className="top-nav__inner">
        <a
          href="/"
          className="brand-link"
          aria-label="Engram home"
          onClick={(event) => {
            if (
              !isGateway ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey ||
              event.button !== 0
            ) {
              return;
            }
            event.preventDefault();
            onReturnHome();
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <Fingerprint size={20} strokeWidth={1.75} />
          </span>
          <span className="brand-name">Engram</span>
          <span className="brand-version mono">v1.2</span>
        </a>

        {!isGateway ? (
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
            <a href="#wire" className="nav-act-link">
              On the wire
            </a>
          </nav>
        ) : null}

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

          <a
            href={COCKPIT_MISSION_CONTROL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn--nav"
          >
            <span>Mission Control</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </div>
    </header>
  );
}
