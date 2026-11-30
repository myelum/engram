/** Type a memory: its SHA-256 engraves a figure. One character changes the whole figure. */

import { useEffect, useState } from "react";
import { Heading } from "../components/Heading.tsx";
import { StaticFigure } from "../components/StaticFigure.tsx";
import { stageStore } from "../stage/store.ts";

const EXAMPLE = "Verify file bytes even when size and mtime match.";

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function flipLast(text: string): string {
  if (text.endsWith(".")) return `${text.slice(0, -1)}!`;
  if (text.endsWith("!")) return `${text.slice(0, -1)}.`;
  return `${text}.`;
}

export function Engrave() {
  const [text, setText] = useState(EXAMPLE);
  const [hash, setHash] = useState("");

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      sha256(text).then((value) => {
        if (!current) return;
        setHash(value);
        stageStore.set({ engraveSeed: value });
      });
    }, 220);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [text]);

  return (
    <section
      id="engrave"
      data-scene="engrave"
      className="scene screen"
      aria-labelledby="engrave-title"
    >
      <StaticFigure seed={hash || "engram"} />
      <div className="copy">
        <Heading id="engrave-title" text="Change one character." />
        <p className="lead">
          This figure is engraved from the SHA-256 of the sentence below. Edit it, and watch the
          figure become a different one. Engram notices change the same way: by hashing, not
          guessing.
        </p>
        <div className="panel engrave-panel">
          <label htmlFor="memory-text">A memory</label>
          <textarea
            id="memory-text"
            rows={3}
            maxLength={400}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="engrave-row">
            <button type="button" className="button button-line" onClick={() => setText(flipLast)}>
              Change the last character
            </button>
            <button type="button" className="button button-line" onClick={() => setText(EXAMPLE)}>
              Reset
            </button>
          </div>
          <p className="hash mono" aria-live="polite">
            <span className="sr-only">SHA-256 </span>
            {(hash.match(/.{8}/g) ?? []).map((group, i) => (
              <span key={i}>{group}</span>
            ))}
          </p>
        </div>
      </div>
    </section>
  );
}
