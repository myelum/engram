/**
 * Accessible `<dialog>` slide-over Ticket Inspector showing full story metadata, active
 * fenced claim, navigable prerequisite/dependent neighbors, linked memories, handoffs,
 * and story-scoped activity history.
 */

import { ArrowLeft, ArrowRight, Bot, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type {
  ActivityEventItem,
  EpicItem,
  HandoffItem,
  MemoryItem,
  StoryItem,
} from "../../server/types.ts";
import { formatBucharestDateTime, formatTtl } from "../lib/format.ts";

type TicketInspectorProps = {
  readonly story: StoryItem | null;
  readonly epics: readonly EpicItem[];
  readonly memories: readonly MemoryItem[];
  readonly handoffs: readonly HandoffItem[];
  readonly activity: readonly ActivityEventItem[];
  readonly nowSecs: number;
  readonly onClose: () => void;
  readonly onSelectStory: (storyId: string) => void;
};

export function TicketInspector({
  story,
  epics,
  memories,
  handoffs,
  activity,
  nowSecs,
  onClose,
  onSelectStory,
}: TicketInspectorProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (story && !dialog.open) {
      dialog.showModal();
    } else if (!story && dialog.open) {
      dialog.close();
    }
  }, [story]);

  const epic = story ? epics.find((e) => e.id === story.epic) : null;
  const linkedMemories = story
    ? memories.filter((m) => m.story === story.id || m.story === story.epic)
    : [];
  const linkedHandoffs = story
    ? handoffs.filter((h) => h.story === story.id || h.story === story.epic)
    : [];
  const storyActivity = story
    ? activity.filter((ev) => ev.story === story.id || ev.story === story.epic).slice(0, 8)
    : [];

  return (
    <dialog
      ref={dialogRef}
      className="inspector-dialog"
      aria-labelledby="inspector-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      {story ? (
        <div className="inspector-body">
          <div className="inspector-header">
            <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              <div
                style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", alignItems: "center" }}
              >
                <span className="mono" style={{ fontWeight: 700, color: "var(--accent-bright)" }}>
                  {story.id}
                </span>
                <span className={`chip chip--${story.priorityLabel.toLowerCase()}`}>
                  {story.priorityLabel} (prio {story.priority})
                </span>
                <span
                  className={`chip ${
                    story.stage === "blocked"
                      ? "chip--danger"
                      : story.stage === "doing"
                        ? "chip--warn"
                        : "chip--ok"
                  }`}
                >
                  {story.stage.toUpperCase()}
                </span>
              </div>
              <h2
                id="inspector-title"
                style={{
                  fontFamily: "var(--font-display)",
                  fontSize: "1.2rem",
                  lineHeight: 1.25,
                }}
              >
                {story.title}
              </h2>
            </div>

            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onClose}
              aria-label="Close ticket inspector"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="inspector-scroll">
            {/* Core metadata */}
            <div className="inspector-block">
              <span className="inspector-block__label">Epic &amp; Workflow</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem" }}>
                <span className="chip">
                  {story.epic}
                  {epic ? ` — ${epic.title}` : ""}
                </span>
                <span className="chip">status: {story.status}</span>
                <span className="chip">owner: {story.owner ?? "unassigned"}</span>
              </div>
            </div>

            {/* Active Lease if claimed */}
            {story.activeClaim ? (
              <div className="claim-card">
                <div className="claim-card__top">
                  <span className="claim-card__harness">
                    <Bot size={14} aria-hidden="true" />
                    <span>
                      Active Claim · {story.activeClaim.harness}/{story.activeClaim.model}
                    </span>
                  </span>
                  <span className="chip chip--warn">
                    TTL {formatTtl(Math.max(0, story.activeClaim.expiresAt - nowSecs))}
                  </span>
                </div>
                <div className="claim-card__meta">
                  <span className="chip">worktree: {story.activeClaim.worktree}</span>
                  <span className="chip">beat #{story.activeClaim.beatSeq}</span>
                  <span className="chip">mode: {story.activeClaim.leaseMode}</span>
                  <span className="chip">run: {story.activeClaim.run}</span>
                </div>
              </div>
            ) : null}

            {/* Acceptance notes */}
            {story.acceptance ? (
              <div className="inspector-block">
                <span className="inspector-block__label">Acceptance Notes</span>
                <p style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
                  {story.acceptance}
                </p>
              </div>
            ) : null}

            {/* Dependency Neighbors */}
            <div className="inspector-block">
              <span className="inspector-block__label">
                Requires Prerequisites ({story.requires.length})
              </span>
              {story.requires.length === 0 ? (
                <span style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
                  None — zero upstream blockers.
                </span>
              ) : (
                <div className="neighbor-list">
                  {story.requires.map((reqId) => (
                    <button
                      key={reqId}
                      type="button"
                      className="neighbor-btn"
                      onClick={() => onSelectStory(reqId)}
                    >
                      <ArrowLeft size={12} aria-hidden="true" />
                      <span>{reqId}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="inspector-block">
              <span className="inspector-block__label">
                Unblocks Downstream ({story.blocks.length})
              </span>
              {story.blocks.length === 0 ? (
                <span style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
                  Terminal leaf story in current DAG.
                </span>
              ) : (
                <div className="neighbor-list">
                  {story.blocks.map((depId) => (
                    <button
                      key={depId}
                      type="button"
                      className="neighbor-btn"
                      onClick={() => onSelectStory(depId)}
                    >
                      <span>{depId}</span>
                      <ArrowRight size={12} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Linked Memories */}
            <div className="inspector-block">
              <span className="inspector-block__label">
                Linked Memories ({linkedMemories.length})
              </span>
              {linkedMemories.length === 0 ? (
                <span style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
                  No story-scoped memories (project pinned invariants apply globally).
                </span>
              ) : (
                linkedMemories.map((m) => (
                  <div key={m.id} className="memory-card">
                    <div className="handoff-card__head">
                      <span
                        className="mono"
                        style={{ fontSize: "var(--text-xs)", fontWeight: 700 }}
                      >
                        {m.id} · {m.kind}
                      </span>
                      <span
                        className="mono"
                        style={{ fontSize: "var(--text-xs)", color: "var(--accent-glow)" }}
                      >
                        heat {m.heat}
                      </span>
                    </div>
                    <p style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>
                      {m.text}
                    </p>
                  </div>
                ))
              )}
            </div>

            {/* Linked Handoffs */}
            {linkedHandoffs.length > 0 ? (
              <div className="inspector-block">
                <span className="inspector-block__label">
                  Linked Handoffs ({linkedHandoffs.length})
                </span>
                {linkedHandoffs.slice(0, 3).map((h) => (
                  <div key={h.handoffId} className="handoff-card">
                    <div className="handoff-card__head">
                      <span className={`chip ${h.isOpen ? "chip--accent" : ""}`}>
                        #{h.handoffId} · {h.isOpen ? "OPEN" : "SUPERSEDED"}
                      </span>
                      <span
                        className="mono"
                        style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}
                      >
                        {formatBucharestDateTime(h.createdAt)} EET
                      </span>
                    </div>
                    <p style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>
                      {h.summary}
                    </p>
                    {h.notes ? (
                      <p
                        style={{
                          fontSize: "var(--text-xs)",
                          color: "var(--text-muted)",
                          lineHeight: 1.5,
                          whiteSpace: "pre-wrap",
                          paddingTop: "0.3rem",
                          borderTop: "1px solid var(--border-subtle)",
                        }}
                      >
                        {h.notes}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {/* Recent Story Activity */}
            {storyActivity.length > 0 ? (
              <div className="inspector-block">
                <span className="inspector-block__label">
                  Recent Activity ({storyActivity.length})
                </span>
                {storyActivity.map((ev) => (
                  <div
                    key={ev.eventId}
                    className="activity-pill"
                    style={{ justifyContent: "space-between" }}
                  >
                    <span className="mono">{ev.kind.toUpperCase()}</span>
                    <span className="mono" style={{ color: "var(--text-muted)" }}>
                      {ev.harness ? `${ev.harness} · ` : ""}
                      {formatBucharestDateTime(ev.at)} EET
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
