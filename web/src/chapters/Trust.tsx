/** Verified recall: change one byte and Engram says it cannot vouch for the line any more. */

import { useEffect, useState } from "react";
import { Heading } from "../components/Heading.tsx";
import { stageStore } from "../stage/store.ts";

const EXCERPT = `let outcome = self.emit_verified_candidates(
    snap.candidates,
    verify_start,
    skipped,
);`;

export function Trust() {
  const [edited, setEdited] = useState(false);

  useEffect(() => {
    stageStore.set({ recallEdited: edited });
  }, [edited]);

  return (
    <section id="trust" data-scene="trust" className="scene screen" aria-labelledby="trust-title">
      <div className="copy">
        <Heading id="trust-title" text="It would rather say less than guess." />
        <p className="lead">
          Before recall returns a line number, Engram hashes the live file and compares it with the
          indexed bytes. A file that changed is counted as <code>needsIndex</code>, never returned
          as stale lines.
        </p>
        <div className="panel console">
          <p className="console-command mono">engram recall verify_recall_candidates</p>
          <div className="console-result" role="status" data-edited={edited}>
            {edited ? (
              <>
                <p className="verdict fail">
                  <span aria-hidden="true">✕</span> No verified hit
                </p>
                <p className="mono">skipped: needsIndex 1</p>
                <p className="note">The file changed after it was indexed.</p>
              </>
            ) : (
              <>
                <p className="verdict ok">
                  <span aria-hidden="true">✓</span> Bytes match the index
                </p>
                <p className="mono">src/source/recall.rs, lines 279 to 323</p>
                <pre>{EXCERPT}</pre>
              </>
            )}
          </div>
          <div className="actions">
            <button
              type="button"
              className="button button-line"
              onClick={() => setEdited(true)}
              disabled={edited}
            >
              Change one byte
            </button>
            <button
              type="button"
              className="button button-line"
              onClick={() => setEdited(false)}
              disabled={!edited}
            >
              Re-index
            </button>
          </div>
        </div>
        <p className="note">
          Declarations and call sites come from tree-sitter and Git metadata, cached per worktree
          and safe to delete.
        </p>
      </div>
    </section>
  );
}
