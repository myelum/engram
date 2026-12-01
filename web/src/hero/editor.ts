/** The editable demo file: highlighting, the verdict it drives, and the one-time self demo. */

import { byId, reducedMotion } from "../dom.ts";
import { drawSmall } from "../seal/figure.ts";
import { blobHash, CHANGED, INSERT, INSERT_AT, ORIGINAL, THEN_HASH } from "./demo-source.ts";

const TOKEN =
  /(\/\/.*$)|("[^"]*"?)|\b(pub|fn|for|in|if|else|return|let|mut|true|false)\b|\b(u32|u64|usize|bool|str)\b|\b(\d+)\b/g;

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function paint(line: string): string {
  let out = "";
  let end = 0;
  for (const m of line.matchAll(TOKEN)) {
    const cls = m[1] ? "c" : m[2] ? "s" : m[3] ? "k" : m[4] ? "t" : "n";
    out += `${escapeHtml(line.slice(end, m.index))}<i class="${cls}">${escapeHtml(m[0])}</i>`;
    end = m.index + m[0].length;
  }
  return out + escapeHtml(line.slice(end));
}

/** Indexes of `lines` that are part of a longest common subsequence with the original. */
function unchanged(lines: readonly string[]): ReadonlySet<number> {
  const old = ORIGINAL.split("\n");
  const n = old.length;
  const m = lines.length;
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  const at = (i: number, j: number) => table[i]?.[j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      (table[i] as Uint16Array)[j] =
        old[i] === lines[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const same = new Set<number>();
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (old[i] === lines[j]) {
      same.add(j);
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return same;
}

function setText(id: string, text: string): void {
  byId(id).textContent = text;
}

/** Writes the verdict for a hash: the test holds on the original bytes, else it needs a rerun. */
function showVerdict(hash: string): void {
  const ok = hash === THEN_HASH;
  const mode = ok ? "ok" : "stale";
  byId("verdict").dataset.state = mode;
  byId("says").dataset.state = mode;
  setText("v-title", ok ? "cargo test retry still holds" : "cargo test retry needs a rerun");
  setText(
    "v-body",
    ok
      ? "The file has the same bytes as when the test passed."
      : "It passed on other bytes, so engram asks for it again.",
  );
  setText("toggle", ok ? "Change the code" : "Undo the change");
  setText(
    "brief",
    ok
      ? "- `cargo test retry`: Pass (Matching) — retry loop"
      : "- `cargo test retry`: Pass (NeedsRecheck) — retry loop [file changed: src/sync/retry.rs]",
  );
  setText("h-now", hash.slice(0, 8));
  setText("eq", ok ? "=" : "≠");
  byId("eq").setAttribute("aria-label", ok ? "matches" : "does not match");
  byId("seal").setAttribute(
    "aria-label",
    ok
      ? "Seal engraved from the hash of src/sync/retry.rs. It is whole: the bytes match."
      : "Seal engraved from the new hash of src/sync/retry.rs. It is broken: the bytes changed.",
  );
  drawSmall(byId<HTMLCanvasElement>("mini-now"), 56, hash, { broken: !ok });
}

/** Redraws the highlight and the hash line from the textarea; returns the file's hash. */
function render(area: HTMLTextAreaElement): string {
  const lines = area.value.split("\n");
  const same = unchanged(lines);
  const hash = blobHash(`${area.value}\n`);
  byId("hl").innerHTML =
    `${lines.map((l, i) => (same.has(i) ? paint(l) : `<mark>${paint(l) || " "}</mark>`)).join("\n")} `;
  setText("hash", hash.match(/.{8}/g)?.join(" ") ?? hash);
  return hash;
}

/** Types the change into the original, or writes it at once for reduced motion. */
function typeChange(area: HTMLTextAreaElement, done: (hash: string) => void): () => void {
  if (reducedMotion.matches) {
    area.value = CHANGED;
    done(render(area));
    return () => {};
  }
  let i = 0;
  const typing = window.setInterval(() => {
    i++;
    area.value = ORIGINAL.slice(0, INSERT_AT) + INSERT.slice(0, i) + ORIGINAL.slice(INSERT_AT);
    const hash = render(area);
    if (i === INSERT.length) {
      window.clearInterval(typing);
      done(hash);
    }
  }, 90);
  return () => window.clearInterval(typing);
}

/** Runs `change` once after `ms`, when the tab is visible, unless the reader got there first. */
function demoOnce(ms: number, touched: () => boolean, change: () => void): void {
  if (reducedMotion.matches) return;
  const demo = () => {
    if (touched()) return;
    if (document.hidden) document.addEventListener("visibilitychange", demo, { once: true });
    else change();
  };
  window.setTimeout(demo, ms);
}

/** What the page can ask of the demo editor. */
export type Editor = {
  /** The hash of what the editor holds now. */
  readonly hash: () => string;
  /** Changes the file once on its own, unless the reader already touched it. */
  readonly demoAfter: (ms: number) => void;
};

/** Wires the demo textarea and its button; `onHash` hears every settled hash. */
export function createEditor(onHash: (hash: string) => void): Editor {
  const area = byId<HTMLTextAreaElement>("code");
  let current = THEN_HASH;
  let touched = false;
  let pending = 0;
  let stopTyping = () => {};

  const settle = (hash: string) => {
    current = hash;
    showVerdict(hash);
    onHash(hash);
  };
  const stop = () => {
    stopTyping();
    window.clearTimeout(pending);
  };
  const change = () => {
    stop();
    stopTyping = typeChange(area, settle);
  };

  area.addEventListener("focus", () => {
    touched = true;
  });
  area.addEventListener("input", () => {
    touched = true;
    stop();
    const hash = render(area);
    pending = window.setTimeout(() => settle(hash), 280);
  });
  byId("toggle").addEventListener("click", () => {
    touched = true;
    stop();
    if (area.value === ORIGINAL) change();
    else {
      area.value = ORIGINAL;
      settle(render(area));
    }
  });

  area.value = ORIGINAL;
  render(area);

  return { hash: () => current, demoAfter: (ms) => demoOnce(ms, () => touched, change) };
}
