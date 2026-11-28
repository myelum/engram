/**
 * Structured Session Handoffs & Active Pinned Invariants / Memory Heat Panel.
 */

import { AlertTriangle, Bookmark, CheckCircle2, FileText, Flame, Sparkles } from "lucide-react";
import type { HandoffItem, MemoryItem } from "../../server/types.ts";
import { formatBucharestDateTime, formatNumber } from "../lib/format.ts";

type HandoffsMemoriesPanelProps = {
  readonly handoffs: readonly HandoffItem[];
  readonly memories: readonly MemoryItem[];
  readonly onSelectStory: (storyId: string) => void;
};

export function HandoffsMemoriesPanel({
  handoffs,
  memories,
  onSelectStory,
}: HandoffsMemoriesPanelProps) {
  return (
    <section className="knowledge-grid" aria-label="Session handoffs and project memories">
      <div className="knowledge-section">
        <div className="fleet-deck__header">
          <div className="fleet-deck__title-group">
            <Sparkles size={17} style={{ color: "var(--accent-bright)" }} aria-hidden="true" />
            <h3 className="fleet-deck__title">Session Handoffs ({handoffs.length})</h3>
          </div>
          <span className="mono" style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
            250K-token clean-session checkpoints
          </span>
        </div>

        {handoffs.length === 0 ? (
          <p className="stage-empty">
            No handoffs saved yet. Run <code className="mono">engram handoff-save</code> before a
            clean context reset.
          </p>
        ) : (
          handoffs.map((h) => (
            <article
              key={h.handoffId}
              className={`handoff-card ${h.isOpen ? "handoff-card--open" : ""}`}
            >
              <div className="handoff-card__head">
                <div
                  style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", alignItems: "center" }}
                >
                  <span className={`chip ${h.isOpen ? "chip--accent" : ""}`}>
                    {h.isOpen ? "OPEN HANDOFF" : "SUPERSEDED"} #{h.handoffId}
                  </span>
                  {h.story ? (
                    <button
                      type="button"
                      className="neighbor-btn"
                      style={{ minHeight: "26px", padding: "2px 8px" }}
                      onClick={() => {
                        if (h.story) onSelectStory(h.story);
                      }}
                    >
                      {h.story}
                    </button>
                  ) : null}
                  {h.branch ? <span className="chip">{h.branch}</span> : null}
                  {h.harness ? (
                    <span className="chip">
                      {h.harness}
                      {h.model ? `/${h.model}` : ""}
                    </span>
                  ) : null}
                  {h.tokenCount !== null ? (
                    <span className="chip">{formatNumber(h.tokenCount)} tok</span>
                  ) : null}
                  {h.snapshotDrifted ? (
                    <span className="chip chip--warn">
                      <AlertTriangle size={11} aria-hidden="true" />
                      <span>HEAD drifted</span>
                    </span>
                  ) : (
                    <span className="chip chip--ok">HEAD matched · {h.snapshotShort}</span>
                  )}
                </div>
                <span className="mono" style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                  {formatBucharestDateTime(h.createdAt)} EET
                </span>
              </div>

              <p
                style={{
                  fontSize: "var(--text-sm)",
                  color: "var(--text-primary)",
                  lineHeight: 1.55,
                }}
              >
                {h.summary}
              </p>

              {h.completed.length > 0 ? (
                <div>
                  <div className="inspector-block__label" style={{ marginBottom: "0.3rem" }}>
                    Completed
                  </div>
                  <ul className="handoff-list">
                    {h.completed.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {h.nextSteps.length > 0 ? (
                <div>
                  <div className="inspector-block__label" style={{ marginBottom: "0.3rem" }}>
                    Next Steps
                  </div>
                  <ul className="handoff-list">
                    {h.nextSteps.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {h.touchedFiles.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem" }}>
                  {h.touchedFiles.map((file) => (
                    <span key={file} className="chip">
                      <FileText size={11} aria-hidden="true" />
                      <span>{file}</span>
                    </span>
                  ))}
                </div>
              ) : null}

              {h.notes ? (
                <div>
                  <div className="inspector-block__label" style={{ marginBottom: "0.3rem" }}>
                    Notes
                  </div>
                  <p
                    style={{
                      fontSize: "var(--text-xs)",
                      color: "var(--text-secondary)",
                      lineHeight: 1.55,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {h.notes}
                  </p>
                </div>
              ) : null}

              {h.verification ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.45rem",
                    fontSize: "var(--text-xs)",
                    color: "var(--ok-text)",
                    paddingTop: "0.35rem",
                    borderTop: "1px solid var(--border-subtle)",
                  }}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>{h.verification}</span>
                </div>
              ) : null}
            </article>
          ))
        )}
      </div>

      <div className="knowledge-section">
        <div className="fleet-deck__header">
          <div className="fleet-deck__title-group">
            <Flame size={17} style={{ color: "var(--accent-bright)" }} aria-hidden="true" />
            <h3 className="fleet-deck__title">
              Pinned Invariants &amp; Memories ({memories.length})
            </h3>
          </div>
          <span className="mono" style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
            Integer heat 0..1000
          </span>
        </div>

        {memories.length === 0 ? (
          <p className="stage-empty">No active memory entries recorded in HEAD snapshot.</p>
        ) : (
          memories.map((mem) => (
            <article
              key={mem.id}
              className={`memory-card ${mem.pinned ? "memory-card--pinned" : ""}`}
            >
              <div className="handoff-card__head">
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "0.35rem",
                    alignItems: "center",
                  }}
                >
                  <span className="mono" style={{ fontWeight: 700, fontSize: "var(--text-xs)" }}>
                    {mem.id}
                  </span>
                  <span className={`chip ${mem.pinned ? "chip--accent" : ""}`}>
                    {mem.pinned ? <Bookmark size={11} aria-hidden="true" /> : null}
                    <span>{mem.pinned ? `PINNED · ${mem.kind}` : mem.kind}</span>
                  </span>
                  <span className="chip">{mem.verificationStatus}</span>
                </div>
                <span
                  className="mono tabular"
                  style={{ fontSize: "var(--text-xs)", color: "var(--accent-glow)" }}
                >
                  heat {mem.heat}
                </span>
              </div>

              <p
                style={{
                  fontSize: "var(--text-sm)",
                  color: "var(--text-secondary)",
                  lineHeight: 1.5,
                }}
              >
                {mem.text}
              </p>

              {mem.evidencePath ? (
                <span className="chip" style={{ alignSelf: "flex-start" }}>
                  {mem.evidencePath}
                  {mem.evidenceSymbol ? `::${mem.evidenceSymbol}` : ""}
                </span>
              ) : null}

              <div className="heat-bar" aria-hidden="true">
                <div className="heat-bar__track">
                  <div
                    className="heat-bar__fill"
                    style={{ width: `${Math.max(4, Math.min(100, mem.heat / 10))}%` }}
                  />
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
