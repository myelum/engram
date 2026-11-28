/**
 * Live Active Agents & Fleet Timeline Strip (Top Priority Mission Control command deck).
 * Renders active fenced claims (`claim_heads`) with live 1-second TTL countdown bars
 * alongside the recent agent activity event timeline.
 */

import { Activity, Bot, Clock, Cpu, GitBranch, HeartPulse } from "lucide-react";
import type { ActiveClaimItem, ActivityEventItem } from "../../server/types.ts";
import { formatBucharestTime, formatRelativeAge, formatTtl } from "../lib/format.ts";

type AgentFleetStripProps = {
  readonly activeClaims: readonly ActiveClaimItem[];
  readonly recentActivity: readonly ActivityEventItem[];
  readonly nowSecs: number;
  readonly onSelectStory: (storyId: string) => void;
};

function eventToneClass(kind: string): string {
  switch (kind) {
    case "claimed":
    case "heartbeat":
      return "chip--warn";
    case "released":
    case "handoff":
      return "chip--ok";
    case "expired":
    case "revoked":
      return "chip--danger";
    default:
      return "";
  }
}

export function AgentFleetStrip({
  activeClaims,
  recentActivity,
  nowSecs,
  onSelectStory,
}: AgentFleetStripProps) {
  const timelineItems = recentActivity.slice(0, 10);

  return (
    <section className="fleet-deck" aria-label="Live agent fleet and fenced leases">
      <div className="fleet-deck__header">
        <div className="fleet-deck__title-group">
          <Bot size={18} style={{ color: "var(--accent-bright)" }} aria-hidden="true" />
          <h2 className="fleet-deck__title">Live Agent Fleet &amp; Fenced Leases</h2>
          <span className={`chip ${activeClaims.length > 0 ? "chip--warn" : "chip--ok"}`}>
            {activeClaims.length > 0
              ? `${activeClaims.length} ACTIVE CLAIM${activeClaims.length === 1 ? "" : "S"}`
              : "FLEET IDLE · READY"}
          </span>
        </div>
        <span className="mono" style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
          Epoch-fenced single-writer claims · live SSE diffing
        </span>
      </div>

      {activeClaims.length > 0 ? (
        <div className="claims-grid">
          {activeClaims.map((claim) => {
            const remaining = Math.max(0, claim.expiresAt - nowSecs);
            const ratio = Math.max(0, Math.min(1, remaining / Math.max(1, claim.ttlTotalSec)));
            const barClass =
              ratio > 0.45
                ? "ttl-meter__fill--ok"
                : ratio > 0.2
                  ? "ttl-meter__fill--warn"
                  : "ttl-meter__fill--danger";

            return (
              <article
                key={`${claim.epoch}-${claim.story}-${claim.claimId}`}
                className="claim-card"
              >
                <div className="claim-card__top">
                  <span className="claim-card__harness">
                    <span className="live-dot live-dot--pulse" aria-hidden="true" />
                    <span>{claim.harness}</span>
                  </span>
                  <span className="chip chip--warn">
                    <HeartPulse size={12} aria-hidden="true" />
                    <span>beat #{claim.beatSeq}</span>
                  </span>
                </div>

                <button
                  type="button"
                  className="claim-card__story-btn"
                  onClick={() => onSelectStory(claim.story)}
                >
                  <span className="claim-card__story-id">{claim.story}</span>
                  <span className="claim-card__story-title">
                    {claim.storyTitle ?? "Active leased story"}
                  </span>
                </button>

                <div className="claim-card__meta">
                  <span className="chip">
                    <Cpu size={11} aria-hidden="true" />
                    <span>{claim.model}</span>
                  </span>
                  <span className="chip">
                    <GitBranch size={11} aria-hidden="true" />
                    <span>{claim.worktree}</span>
                  </span>
                  <span className="chip">mode: {claim.leaseMode}</span>
                  <span className="chip" title={`Run ${claim.run} · Turn ${claim.turn}`}>
                    {claim.run.slice(0, 10)} / {claim.turn.slice(0, 8)}
                  </span>
                </div>

                <div className="ttl-meter">
                  <div className="ttl-meter__labels">
                    <span>Lease TTL</span>
                    <span className="tabular">{formatTtl(remaining)} left</span>
                  </div>
                  <div
                    className="ttl-meter__track"
                    role="progressbar"
                    aria-label={`Lease TTL for ${claim.story}`}
                    aria-valuenow={remaining}
                    aria-valuemin={0}
                    aria-valuemax={claim.ttlTotalSec}
                  >
                    <div
                      className={`ttl-meter__fill ${barClass}`}
                      style={{ transform: `scaleX(${ratio})` }}
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="fleet-idle-banner">
          <span>
            No unexpired `claim_heads` leases right now. Export{" "}
            <code className="mono" style={{ color: "var(--accent-glow)" }}>
              ENGRAM_STORY=&lt;ID&gt;
            </code>{" "}
            or run <code className="mono">engram claim</code> to watch live heartbeats stream here.
          </span>
          <span className="chip">
            <Clock size={12} aria-hidden="true" />
            <span>Polling WAL live</span>
          </span>
        </div>
      )}

      {timelineItems.length > 0 ? (
        <div>
          <div
            className="mono"
            style={{
              fontSize: "0.75rem",
              color: "var(--text-muted)",
              marginBottom: "0.5rem",
              display: "flex",
              alignItems: "center",
              gap: "0.4rem",
            }}
          >
            <Activity size={13} aria-hidden="true" />
            <span>RECENT AGENT TIMELINE ({timelineItems.length})</span>
          </div>
          <ul className="activity-strip" aria-label="Recent agent activity events">
            {timelineItems.map((ev) => (
              <li key={ev.eventId} className="activity-pill">
                <span className={`chip activity-pill__kind ${eventToneClass(ev.kind)}`}>
                  {ev.kind}
                </span>
                {ev.harness ? (
                  <span className="mono" style={{ color: "var(--text-primary)" }}>
                    {ev.harness}
                    {ev.model ? `/${ev.model}` : ""}
                  </span>
                ) : null}
                {ev.story ? (
                  <button
                    type="button"
                    className="neighbor-btn"
                    style={{ minHeight: "24px", padding: "1px 7px" }}
                    onClick={() => {
                      if (ev.story) onSelectStory(ev.story);
                    }}
                  >
                    {ev.story}
                  </button>
                ) : (
                  <span className="mono">{ev.snapshotShort}</span>
                )}
                <span className="mono" style={{ color: "var(--text-muted)" }}>
                  {formatBucharestTime(ev.at)} ({formatRelativeAge(ev.at, nowSecs)})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
