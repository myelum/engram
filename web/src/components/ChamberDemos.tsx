/**
 * Tactile interactive mechanical micro-demonstrations rendered inside each zoomed Engram Chamber:
 * - L1 Ledger: append-only rollback (`R -> A`) leaving files untouched
 * - L2 Recall: live `gix` blob verification holding back stale lines on edit (`needsIndex`)
 * - Fenced Leases: epoch fence takeover rejecting late releases (`lease_lost`)
 * - 250K Handoffs: `engram boot` token budget allocator (`600` / `4,096` / `32,768` tok)
 */

import { useState } from "react";
import type { ChamberId } from "../lib/showcase-data.ts";

function LedgerRollbackDemo() {
  const [rolledBack, setRolledBack] = useState(true);
  const snapshots = [
    { id: "A", knew: "Hash the file on every hit.", files: "files v1", isBack: false },
    { id: "B", knew: "Trust size and mtime.", files: "files v2", isBack: false },
    { id: "C", knew: "Skip hash if clean.", files: "files v3", isBack: false },
    { id: "R", knew: "Restored from A.", files: "files still v3", isBack: true },
  ] as const;

  return (
    <div className="micro-demo">
      <div className="micro-demo__head">
        <span className="mono micro-demo__label">Interactive · Append-only rollback</span>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          aria-pressed={rolledBack}
          onClick={() => setRolledBack((prev) => !prev)}
        >
          {rolledBack ? "Undo rollback R" : "Roll back to A"}
        </button>
      </div>

      <div className={`rollback-graph ${rolledBack ? "is-rolled" : ""}`}>
        <svg
          className="rollback-arc"
          viewBox="0 0 100 32"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M 87.5 30 C 78 2, 22 2, 12.5 30" vectorEffect="non-scaling-stroke" />
        </svg>
        <ol className="rollback-snaps">
          {snapshots.map((snap) => (
            <li
              key={snap.id}
              className={`rollback-snap ${snap.isBack ? "rollback-snap--back" : ""}`}
            >
              <span className="rollback-snap__id mono">{snap.id}</span>
              <span className="rollback-snap__dot" aria-hidden="true" />
              <span className="rollback-snap__knew">{snap.knew}</span>
              <span className="rollback-snap__files mono">{snap.files}</span>
            </li>
          ))}
        </ol>
      </div>

      <p className="micro-demo__status" role="status">
        {rolledBack
          ? "Snapshot R appends a pointer back to A. B and C remain readable; working files stay at v3."
          : "HEAD is at C. Rollback appends a new snapshot rather than erasing history."}
      </p>
    </div>
  );
}

const VERIFY_STEPS = [
  {
    action: "Edit the file",
    answer: "fn verify_blob · lines 3–6 (verified)",
    blob: "blob 9f3c8a12",
    edited: false,
    stale: false,
  },
  {
    action: "Index again (0.22 s)",
    answer: "Held back: file changed on disk (needsIndex)",
    blob: "live 41ab7e04 != cached 9f3c8a12",
    edited: true,
    stale: true,
  },
  {
    action: "Reset demo",
    answer: "fn verify_blob · lines 5–8 (verified)",
    blob: "blob 41ab7e04",
    edited: true,
    stale: false,
  },
] as const;

function BlobVerifyDemo() {
  const [stepIndex, setStepIndex] = useState(0);
  const current = VERIFY_STEPS[stepIndex] ?? VERIFY_STEPS[0];

  const baseLines = [
    { text: "use crate::source::Handle;", hit: false, added: false },
    { text: "", hit: false, added: false },
    ...(current.edited
      ? [
          { text: "/// Bounds read to 1 MiB and verifies live blob.", hit: false, added: true },
          { text: "", hit: false, added: true },
        ]
      : []),
    { text: "pub fn verify_blob(file: &Handle) -> Check {", hit: true, added: false },
    { text: "    let bytes = file.read_bounded()?;", hit: true, added: false },
    { text: "    Check::of(hash_blob(&bytes))", hit: true, added: false },
    { text: "}", hit: true, added: false },
  ];

  return (
    <div className="micro-demo">
      <div className="micro-demo__head">
        <span className="mono micro-demo__label">Interactive · Live gix blob check</span>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => setStepIndex((prev) => (prev + 1) % VERIFY_STEPS.length)}
        >
          {current.action}
        </button>
      </div>

      <div className={`verify-bench ${current.stale ? "is-stale" : ""}`}>
        <ol className="verify-code mono">
          {baseLines.map((line, idx) => (
            <li
              key={`${idx}-${line.text}`}
              className={`${line.hit ? "is-hit" : ""} ${line.added ? "is-added" : ""}`}
            >
              <span className="verify-code__num">{idx + 1}</span>
              <code>{line.text || " "}</code>
            </li>
          ))}
        </ol>
        <div aria-live="polite">
          <dl className="verify-result">
            <div>
              <dt>engram recall verify_blob</dt>
              <dd className={current.stale ? "verify-result__warn" : "verify-result__ok"}>
                {current.answer}
              </dd>
            </div>
            <div>
              <dt>Checked against live disk</dt>
              <dd className="mono">{current.blob}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}

function LeaseFenceDemo() {
  const [phase, setPhase] = useState<0 | 1 | 2>(2);
  const events = [
    { at: "12:00:00", text: "Agent 1 claims story FR27 and receives epoch fence 81.", minPhase: 0 },
    { at: "12:00:20", text: "Heartbeat accepted (beat_seq 2). Process then hangs.", minPhase: 0 },
    { at: "12:01:50", text: "90 s timer expires; lease transitions to stale.", minPhase: 1 },
    {
      at: "12:01:51",
      text: "Agent 2 claims FR27 -> expires fence 81, acquires fence 94.",
      minPhase: 1,
    },
    {
      at: "12:02:04",
      text: "Agent 1's late release arrives -> refused with lease_lost; fence 94 holds.",
      minPhase: 2,
    },
  ] as const;

  const buttonLabel =
    phase === 0
      ? "Expire & transfer lease"
      : phase === 1
        ? "Send late release"
        : "Replay from claim";

  return (
    <div className="micro-demo">
      <div className="micro-demo__head">
        <span className="mono micro-demo__label">Interactive · Epoch fence timeline</span>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => setPhase((prev) => ((prev + 1) % 3) as 0 | 1 | 2)}
        >
          {buttonLabel}
        </button>
      </div>

      <ol className="lease-log" role="status">
        {events.map((ev) => {
          const active = phase >= ev.minPhase;
          return (
            <li key={ev.at} className={`lease-log__row ${active ? "is-active" : ""}`}>
              <time className="mono">{ev.at}</time>
              <span>{ev.text}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const BUDGET_PRESETS = [
  {
    id: "lean",
    label: "Compact worker · 600 tok",
    command: "engram boot --story FR27 --max-tokens 600",
    total: 600,
    segments: [
      { name: "Pinned invariants", tokens: 182 },
      { name: "Active story (1)", tokens: 146 },
      { name: "Compact handoff", tokens: 220 },
    ],
  },
  {
    id: "default",
    label: "v1.2 Default · 4,096 tok",
    command: "engram boot --story FR27",
    total: 4096,
    segments: [
      { name: "Pinned invariants + warm memories", tokens: 960 },
      { name: "Ready DAG frontier (5 stories)", tokens: 780 },
      { name: "Structured handoff + 8 KiB notes", tokens: 1440 },
    ],
  },
  {
    id: "ceiling",
    label: "Hard ceiling · 32,768 tok",
    command: "engram boot --story FR27 --max-tokens 32768",
    total: 32768,
    segments: [
      { name: "Full verified memory history", tokens: 5200 },
      { name: "Ready frontier + blocker explanations", tokens: 3400 },
      { name: "Deep handoff chain + code outlines", tokens: 8600 },
    ],
  },
] as const;

function HandoffBudgetDemo() {
  const [presetIdx, setPresetIdx] = useState(1);
  const preset = BUDGET_PRESETS[presetIdx] ?? BUDGET_PRESETS[1];
  const used = preset.segments.reduce((acc, s) => acc + s.tokens, 0);
  const pct = Math.min(100, Math.round((used / preset.total) * 100));

  return (
    <div className="micro-demo">
      <div className="micro-demo__head">
        <span className="mono micro-demo__label">Interactive · cl100k_base budget allocator</span>
        <div className="micro-pills" role="tablist" aria-label="Boot budget presets">
          {BUDGET_PRESETS.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={idx === presetIdx}
              className={`micro-pill ${idx === presetIdx ? "micro-pill--active" : ""}`}
              onClick={() => setPresetIdx(idx)}
            >
              {item.id === "lean" ? "600" : item.id === "default" ? "4,096" : "32,768"}
            </button>
          ))}
        </div>
      </div>

      <code className="budget-cmd mono">$ {preset.command}</code>

      <div
        className="budget-meter"
        role="progressbar"
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={preset.total}
        aria-label={`Token usage ${used} of ${preset.total}`}
      >
        <div className="budget-meter__bar" style={{ width: `${pct}%` }} />
      </div>

      <ul className="budget-breakdown">
        {preset.segments.map((seg) => (
          <li key={seg.name}>
            <span>{seg.name}</span>
            <span className="mono tabular">{seg.tokens.toLocaleString("en-US")} tok</span>
          </li>
        ))}
        <li className="budget-breakdown__total">
          <span>Packed / Budget ceiling</span>
          <span className="mono tabular">
            {used.toLocaleString("en-US")} / {preset.total.toLocaleString("en-US")} tok ({pct}%)
          </span>
        </li>
      </ul>
    </div>
  );
}

/** Dispatches the dedicated interactive mechanical demo for the zoomed-in Engram Chamber. */
export function ChamberDemo({ chamberId }: { readonly chamberId: ChamberId }) {
  switch (chamberId) {
    case "l1-ledger":
      return <LedgerRollbackDemo />;
    case "l2-recall":
      return <BlobVerifyDemo />;
    case "fenced-leases":
      return <LeaseFenceDemo />;
    case "session-handoffs":
      return <HandoffBudgetDemo />;
  }
}
