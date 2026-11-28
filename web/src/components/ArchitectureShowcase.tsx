/**
 * Four-pillar interactive architectural deep-dive for Engram's L1/L2 engine,
 * animated with GSAP ScrollTrigger staggered reveals (disabled under reduced motion).
 */

import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Cpu, Database, FileCode2, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";
import { useReducedMotion } from "../hooks/useReducedMotion.ts";
import { formatBytes, formatNumber } from "../lib/format.ts";

gsap.registerPlugin(ScrollTrigger);

type PillarSpec = {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly summary: string;
  readonly metric: string;
  readonly icon: "ledger" | "recall" | "leases" | "handoffs";
  readonly bullets: readonly string[];
  readonly specDiagram: string;
};

type ArchitectureShowcaseProps = {
  readonly overview: OverviewPayload | null;
};

function renderPillarIcon(kind: PillarSpec["icon"]) {
  switch (kind) {
    case "ledger":
      return <Database size={18} aria-hidden="true" />;
    case "recall":
      return <FileCode2 size={18} aria-hidden="true" />;
    case "leases":
      return <ShieldCheck size={18} aria-hidden="true" />;
    case "handoffs":
      return <Cpu size={18} aria-hidden="true" />;
  }
}

export function ArchitectureShowcase({ overview }: ArchitectureShowcaseProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const reducedMotion = useReducedMotion();
  const [activeId, setActiveId] = useState<string>("l1-ledger");

  const cacheSizeText = overview ? formatBytes(overview.totals.cacheBytes) : "—";
  const symbolCountText = overview
    ? `${formatNumber(overview.totals.indexedSymbols)} symbols`
    : "— symbols";
  const ledgerSizeText = overview ? formatBytes(overview.totals.ledgerBytes) : "—";

  const pillars: readonly PillarSpec[] = [
    {
      id: "l1-ledger",
      code: "LAYER 01",
      title: "L1 Content-Addressed Ledger",
      summary:
        "Immutable SHA-256 Merkle snapshots across 32-bucket CAS sets, canonical RFC 8785 JSON preimages, and integer heat decay.",
      metric: `Ledger footprint: ${ledgerSizeText} · 0 floats`,
      icon: "ledger",
      bullets: [
        "Every commit produces a verifiable SHA-256 snapshot linking active memories, tickets, and DAG edges via 1024-byte 32-bucket roots.",
        "Deterministic 256-step integer half-life heat table guarantees identical boot rankings across Linux, macOS, and Windows.",
        "Secret screening runs on every mutation preimage before SQLite commits; pinned invariants stay locked at heat 1000.",
      ],
      specDiagram: `SNAPSHOT_HEAD (SHA-256)
 ├── active_memory_set ──▶ [32 × 32B bucket hashes] ──▶ memory_rev ──▶ memory_text (FTS5)
 ├── ticket_set        ──▶ [32 × 32B bucket hashes] ──▶ ticket_rev (epic | story, P0..P3)
 ├── edge_set          ──▶ [32 × 32B bucket hashes] ──▶ story ──requires──▶ prereq
 └── blocked_stories   ──▶ materialized topological closure per (ticket_set, edge_set)`,
    },
    {
      id: "l2-recall",
      code: "LAYER 02",
      title: "L2 Verified Tree-Sitter Recall",
      summary:
        "Disposable per-worktree v3 cache.db paired with compiled-in grammars and live gix blob verification on every code span.",
      metric: `${cacheSizeText} v3 cache · ${symbolCountText}`,
      icon: "recall",
      bullets: [
        "Normalized v3 SQLite schema slashes worktree cache footprint by 72.4% (193.1 MiB → 53.3 MiB) without dropping symbol precision.",
        "Every recall hit re-verifies handle identity and git blob OID against the live worktree — zero stale line numbers ever returned.",
        "Separate connection and lifecycle lock (`cache.lock`) ensure disposable cache rebuilds never block or touch the L1 ledger.",
      ],
      specDiagram: `worktrees/<root_id>/cache.db (PRAGMA user_version = 3)
 ├── files       ──▶ path_key, handle_identity, size, mtime_ns, blob_id
 ├── symbols     ──▶ kind, name, enclosing_symbol, signature, [first_line..last_line]
 ├── call_sites  ──▶ verified caller → callee spans across worktree commits
 └── live check  ──▶ gix blob hash match before returning token-budgeted excerpt`,
    },
    {
      id: "fenced-leases",
      code: "CONTROL PLANE",
      title: "Fenced Agent Leases",
      summary:
        "Epoch-fenced single-writer claims with heartbeat telemetry, timer/event modes, and atomic commit + releaseClaim receipts.",
      metric: `${overview?.totals.activeClaims ?? 0} live active claims · epoch-fenced`,
      icon: "leases",
      bullets: [
        "Only one agent can hold an unexpired claim on a story per epoch; concurrent claims fail closed with typed conflict errors.",
        "Event-driven or timer heartbeats increment `beat_seq` and extend `expires_at` without touching immutable snapshot history.",
        "Atomic `commit.releaseClaim` verifies the old fence, appends the snapshot, releases the lease, and revokes ineligible fences.",
      ],
      specDiagram: `claim_heads (PK: epoch, story)
 ├── fence tuple  ──▶ (claim_id, run, turn, session, harness, model, worktree)
 ├── heartbeat    ──▶ beat_seq++, last_heartbeat_at, expires_at (TTL countdown)
 └── commit gate  ──▶ expectHead + unexpired fence ──▶ snapshot + activity_events`,
    },
    {
      id: "session-handoffs",
      code: "CONTINUITY",
      title: "250K-Token Clean-Session Handoffs",
      summary:
        "MELT-style bounded checkpoints capturing completed work, next steps, touched files, and drift detection across context resets.",
      metric: `${overview?.totals.openHandoffs ?? 0} open handoffs · ≤499 tok boot`,
      icon: "handoffs",
      bullets: [
        "When an agent session approaches ~250K tokens, `engram handoff-save` persists a crisp structured checkpoint tied to HEAD.",
        "Fresh sessions call `engram boot` (≤499 `cl100k_base` tokens in ~25ms) and receive `latestHandoff` plus `snapshotDrifted` status.",
        "Superseding a handoff resolves the prior checkpoint cleanly so Mission Control always surfaces the exact frontier.",
      ],
      specDiagram: `engram boot --story FR27  (~25 ms, <= 499 cl100k_base tokens)
 ├── hot[]         ──▶ pinned invariants + top decayed findings
 ├── ready[]       ──▶ highest-priority unblocked story on DAG frontier
 └── latestHandoff ──▶ { summary, completed[], nextSteps[], touchedFiles[], drifted }`,
    },
  ];

  const selected = pillars.find((p) => p.id === activeId) ?? pillars[0];

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || reducedMotion) return;

    const ctx = gsap.context(() => {
      gsap.from(".pillar-card", {
        y: 26,
        opacity: 0,
        duration: 0.58,
        stagger: 0.08,
        ease: "power3.out",
        clearProps: "transform,opacity",
        scrollTrigger: {
          trigger: el,
          start: "top 82%",
          once: true,
        },
      });
    }, el);

    return () => ctx.revert();
  }, [reducedMotion]);

  return (
    <section id="architecture" ref={sectionRef} className="section" aria-labelledby="arch-heading">
      <div className="section__header">
        <span className="section__kicker">System architecture</span>
        <h2 id="arch-heading" className="section__heading">
          Inside the engine.
        </h2>
        <p className="section__desc">
          Engram separates authoritative Merkle memory from disposable code indexes, enforces strict
          token budgets in Rust, and fences every concurrent agent with epoch-scoped leases.
        </p>
      </div>

      <div className="pillars-grid" role="tablist" aria-label="Engram architecture layers">
        {pillars.map((pillar) => {
          const isActive = pillar.id === activeId;
          return (
            <button
              key={pillar.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={`panel-${pillar.id}`}
              className={`pillar-card ${isActive ? "pillar-card--active" : ""}`}
              onClick={() => setActiveId(pillar.id)}
            >
              <div className="pillar-card__top">
                <span className="pillar-card__icon">{renderPillarIcon(pillar.icon)}</span>
                <span className="pillar-card__code">{pillar.code}</span>
              </div>
              <h3 className="pillar-card__title">{pillar.title}</h3>
              <p className="pillar-card__summary">{pillar.summary}</p>
              <div className="pillar-card__metric">{pillar.metric}</div>
            </button>
          );
        })}
      </div>

      {selected ? (
        <div
          id={`panel-${selected.id}`}
          role="tabpanel"
          className="pillar-detail"
          aria-label={selected.title}
        >
          <div>
            <span className="section__kicker">{selected.code} · Invariants</span>
            <h3 className="pillar-card__title" style={{ marginTop: "0.4rem", fontSize: "1.35rem" }}>
              {selected.title}
            </h3>
            <ul className="pillar-detail__list">
              {selected.bullets.map((bullet) => (
                <li key={bullet}>
                  <span className="pillar-detail__bullet" aria-hidden="true" />
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="pillar-detail__spec-box">
            <pre>{selected.specDiagram}</pre>
          </div>
        </div>
      ) : null}
    </section>
  );
}
