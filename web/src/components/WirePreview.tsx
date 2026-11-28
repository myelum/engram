/**
 * Interactive CLI command & deterministic JSON wire envelope explorer hydrated with live
 * metrics from the running Engram projects.
 */

import { Check, Copy, Terminal } from "lucide-react";
import { useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { formatBytes } from "../lib/format.ts";

type WireTabId = "boot" | "ready" | "claim" | "handoff" | "recall";

type WirePreviewProps = {
  readonly overview: OverviewPayload | null;
};

type WireSample = {
  readonly id: WireTabId;
  readonly label: string;
  readonly command: string;
  readonly note: string;
  readonly envelope: string;
};

export function WirePreview({ overview }: WirePreviewProps) {
  const [activeTab, setActiveTab] = useState<WireTabId>("boot");
  const [copied, setCopied] = useState(false);

  const primary = overview?.projects[0];
  const headHash =
    primary?.headHash ?? "5f7ad43d765da77664e0a41be89c56c3bfde1afe469aee53196c4f8891c6246f";
  const projLabel = primary?.label ?? "navo";
  const epoch = primary?.epoch ?? 1;
  const readyCount = primary?.counts.ready ?? 18;
  const blockedCount = primary?.counts.blocked ?? 11;
  const filesIndexed = primary?.cacheStats?.files ?? 4510;
  const symbolsIndexed = primary?.cacheStats?.symbols ?? 72924;
  const cacheStr = primary?.cacheStats ? formatBytes(primary.cacheStats.bytes) : "53.3 MiB";

  const samples: readonly WireSample[] = [
    {
      id: "boot",
      label: "engram boot",
      command: "engram boot --budget-tokens 499",
      note: "Exact cl100k_base preflighted hot packet with pinned invariants, top ready story, and live handoff hint (~25ms).",
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "boot",
          data: {
            project: projLabel,
            snapshot: headHash.slice(0, 16),
            epoch,
            hot: [
              { id: "INV-UI", kind: "invariant", heat: 1000, pinned: true },
              { id: "INV-SAFETY", kind: "invariant", heat: 1000, pinned: true },
            ],
            ready: [{ id: "FR27", epic: "E-FR", priority: 3 }],
            latestHandoff: { open: primary?.openHandoffs ?? 1, snapshotDrifted: false },
          },
          budget: { maxTokens: 499, usedTokens: 312, truncated: false },
        },
        null,
        2,
      ),
    },
    {
      id: "ready",
      label: "engram ready",
      command: "engram ready --limit 5",
      note: "Returns the actionable DAG frontier: unblocked todo stories ordered by priority DESC, logical ID ASC.",
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "ready",
          data: {
            snapshot: headHash.slice(0, 16),
            summary: { ready: readyCount, blocked: blockedCount },
            items: [
              { id: "FR27", epic: "E-FR", priority: 3, status: "todo" },
              { id: "FR29", epic: "E-FR", priority: 3, status: "todo" },
              { id: "FR6", epic: "E-FR", priority: 3, status: "todo" },
              { id: "NV12C", epic: "E-TERM", priority: 3, status: "todo" },
            ],
          },
        },
        null,
        2,
      ),
    },
    {
      id: "claim",
      label: "engram claim",
      command: "engram claim --story FR27 --harness claude --lease-mode event --ttl 300",
      note: "Acquires an epoch-fenced single-writer lease visible immediately on Mission Control via WAL + SSE.",
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "claim",
          data: {
            epoch,
            story: "FR27",
            claimId: 42,
            harness: "claude",
            leaseMode: "event",
            beatSeq: 1,
            ttlSeconds: 300,
          },
        },
        null,
        2,
      ),
    },
    {
      id: "handoff",
      label: "engram handoff",
      command: "engram handoff --story E-FR",
      note: "Structured 250K-token clean-session handoff with drift detection against current Merkle HEAD.",
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "handoff",
          data: {
            epoch,
            story: "E-FR",
            snapshotDrifted: false,
            verification: `${projLabel} git status clean; engram check ok`,
            touchedFiles: [
              "crates/navo-core/src/find/matcher.rs",
              "crates/navo-ui/src/find_results/mod.rs",
            ],
          },
        },
        null,
        2,
      ),
    },
    {
      id: "recall",
      label: "engram recall",
      command: 'engram recall --query "scroll sticky band" --budget-tokens 1200',
      note: `Verified L2 tree-sitter span recall over ${filesIndexed.toLocaleString()} files & ${symbolsIndexed.toLocaleString()} symbols (${cacheStr} v3 cache).`,
      envelope: JSON.stringify(
        {
          v: 1,
          ok: true,
          op: "recall",
          data: {
            cacheFormatVersion: 3,
            indexedFiles: filesIndexed,
            indexedSymbols: symbolsIndexed,
            verifiedAgainstLiveBlob: true,
            spans: [
              {
                path: "crates/navo-ui/src/find_results/mod.rs",
                symbol: "FindResultsModel",
                lines: [42, 98],
                fresh: true,
              },
            ],
          },
        },
        null,
        2,
      ),
    },
  ];

  const current = samples.find((s) => s.id === activeTab) ?? samples[0];

  async function handleCopy() {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted browser contexts.
    }
  }

  return (
    <section className="section" aria-labelledby="wire-heading">
      <div className="section__header">
        <span className="section__kicker">Protocol · RequestV1 &amp; Stdio MCP</span>
        <h2 id="wire-heading" className="section__heading">
          On the wire.
        </h2>
        <p className="section__desc">
          Claude Code, Codex, Pi, and Antigravity all speak the exact same strict JSON envelope over
          CLI or stdio MCP (`2025-06-18`) — zero harness logic inside the Rust engine.
        </p>
      </div>

      <div className="wire-shell">
        <div className="wire-shell__bar">
          <div className="wire-tabs" role="tablist" aria-label="Engram CLI commands">
            {samples.map((sample) => (
              <button
                key={sample.id}
                type="button"
                role="tab"
                aria-selected={sample.id === activeTab}
                className={`wire-tab ${sample.id === activeTab ? "wire-tab--active" : ""}`}
                onClick={() => {
                  setActiveTab(sample.id);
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
            onClick={() => void handleCopy()}
            aria-label="Copy CLI command"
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
          <div className="wire-body">
            <div className="wire-pane">
              <div className="chip chip--accent" style={{ alignSelf: "flex-start" }}>
                <Terminal size={13} aria-hidden="true" />
                <span>CLI / MCP Request</span>
              </div>
              <div className="wire-cmd">
                <code>$ {current.command}</code>
              </div>
              <p className="section__desc" style={{ fontSize: "var(--text-sm)" }}>
                {current.note}
              </p>
              <div className="story-card__meta">
                <span className="chip">RFC 8785 Canonical</span>
                <span className="chip">cl100k_base Budgeted</span>
                <span className="chip">Strict Duplicate-Key Reject</span>
              </div>
            </div>

            <div className="wire-pane">
              <div className="chip" style={{ alignSelf: "flex-start" }}>
                <span>Live Hydrated Envelope · {projLabel}</span>
              </div>
              <pre className="wire-json">
                <code>{current.envelope}</code>
              </pre>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
