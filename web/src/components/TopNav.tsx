/**
 * Persistent top navigation bar with Engram geometric crest, SPA route switcher,
 * live active-agent counter badge, and real-time SSE status in Europe/Bucharest time.
 */

import { Activity, Fingerprint, Layers } from "lucide-react";
import type { StreamConnectionState } from "../hooks/useEngramStream.ts";
import { formatBucharestTime } from "../lib/format.ts";

export type AppRoute = "landing" | "tickets";

type TopNavProps = {
  readonly route: AppRoute;
  readonly onNavigate: (route: AppRoute) => void;
  readonly connectionState: StreamConnectionState;
  readonly lastSyncAt: number | null;
  readonly activeAgentsCount: number;
};

function connectionLabel(state: StreamConnectionState): string {
  if (state === "connected") return "LIVE";
  if (state === "reconnecting") return "RECONNECTING";
  if (state === "offline") return "OFFLINE";
  return "SYNCING";
}

export function TopNav({
  route,
  onNavigate,
  connectionState,
  lastSyncAt,
  activeAgentsCount,
}: TopNavProps) {
  function handleRouteClick(target: AppRoute, event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onNavigate(target);
  }

  return (
    <header className="top-nav">
      <div className="top-nav__inner">
        <a
          href="/"
          className="brand-link"
          onClick={(e) => handleRouteClick("landing", e)}
          aria-label="Engram home"
        >
          <span className="brand-mark" aria-hidden="true">
            <Fingerprint size={29} strokeWidth={1.55} />
          </span>
          <span className="brand-text">
            <span className="brand-name">Engram</span>
          </span>
        </a>

        <nav className="nav-links" aria-label="Primary">
          <a
            href="/"
            className={`nav-tab ${route === "landing" ? "nav-tab--active" : ""}`}
            aria-current={route === "landing" ? "page" : undefined}
            onClick={(e) => handleRouteClick("landing", e)}
          >
            <Layers size={14} aria-hidden="true" />
            <span>Overview</span>
          </a>
          <a
            href="/tickets"
            className={`nav-tab ${route === "tickets" ? "nav-tab--active" : ""}`}
            aria-current={route === "tickets" ? "page" : undefined}
            onClick={(e) => handleRouteClick("tickets", e)}
          >
            <Activity size={14} aria-hidden="true" />
            <span>Mission Control</span>
            {activeAgentsCount > 0 ? (
              <span className="nav-tab__badge" title={`${activeAgentsCount} active fenced leases`}>
                {activeAgentsCount}
              </span>
            ) : null}
          </a>
        </nav>

        <div className="nav-status" role="status" aria-live="polite">
          <span className={`live-pill live-pill--${connectionState}`}>
            <span
              className={`live-dot ${connectionState === "connected" ? "live-dot--pulse" : ""}`}
              aria-hidden="true"
            />
            <span>{connectionLabel(connectionState)}</span>
          </span>
          {lastSyncAt !== null ? (
            <span className="sync-clock" title="Last ledger sync (Europe/Bucharest)">
              {formatBucharestTime(lastSyncAt)} EET
            </span>
          ) : null}
        </div>
      </div>
    </header>
  );
}
