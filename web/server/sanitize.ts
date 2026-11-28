/**
 * Pure privacy sanitization, label derivation, and Engram deterministic integer heat decay.
 * Zero I/O; guarantees raw host paths, emails, and token strings never leave the server.
 */

import type { MemoryKind, PriorityLabel, PriorityScore } from "./types.ts";

const PIN_HEAT = 1_000;

/**
 * Exact 256-entry integer decay table matching `src/core/heat.rs`:
 * `T[r] = round(1_000_000 * 2^(-r/256))` for `0 <= r < 256`.
 */
const DECAY_TABLE: readonly number[] = Array.from({ length: 256 }, (_, r) =>
  Math.round(1_000_000 * 2 ** (-r / 256)),
);

const DECAY_PARAMS: Readonly<Record<MemoryKind, readonly [number, number]>> = {
  invariant: [90 * 1_440, 1_000],
  decision: [30 * 1_440, 950],
  blocker: [7 * 1_440, 1_000],
  finding: [14 * 1_440, 800],
  file: [2 * 1_440, 750],
};

const ABS_UNIX_PATH_RE =
  /(?:^|[\s"'(`[,=])(\/(?:mnt|home|Users|srv|var|etc|root|opt|tmp|media|run|usr)\/[A-Za-z0-9._/@~+-]+(?:\s|$|["')`\],:;]))/g;
const ABS_WIN_PATH_RE = /[A-Za-z]:\\(?:Users|Windows|ProgramData|Projects)\\[^\s"'`),;]+/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,120}\.[A-Za-z]{2,24}\b/g;
const SECRET_TOKEN_RE =
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|sk-ant|sk-proj|sk|xoxb|xoxp|AKIA|kr)_[A-Za-z0-9_-]{12,}\b/g;

/** Computes Engram's deterministic integer heat score (`0..=1000`) for one memory record. */
export function computeHeat(
  kind: MemoryKind,
  pinned: boolean,
  lastTouchSecs: number,
  asOfSecs: number,
): number {
  if (pinned) return PIN_HEAT;
  const touchMin = Math.floor(lastTouchSecs / 60);
  const asOfMin = Math.floor(asOfSecs / 60);
  const ageMinutes = Math.max(0, asOfMin - touchMin);
  const [halfLifeMinutes, weight] = DECAY_PARAMS[kind];
  const k = Math.floor((ageMinutes * 256) / halfLifeMinutes);
  if (k >= 16 * 256) return 0;
  const shift = Math.floor(k / 256);
  const rem = k % 256;
  const factor = DECAY_TABLE[rem] ?? 1_000_000;
  const denominator = 1_000_000 * 2 ** shift;
  return Math.floor((weight * factor) / denominator);
}

/** Maps Engram's descending numeric priority (`3..0`) to `P0..P3` display labels. */
export function priorityToLabel(priority: PriorityScore): PriorityLabel {
  switch (priority) {
    case 3:
      return "P0";
    case 2:
      return "P1";
    case 1:
      return "P2";
    case 0:
      return "P3";
  }
}

/** Clamps arbitrary DB priority integers into Engram's valid `0..3` scale. */
export function normalizePriority(raw: number | null | undefined): PriorityScore {
  if (raw === 3 || raw === 2 || raw === 1 || raw === 0) return raw;
  if (typeof raw === "number" && raw > 3) return 3;
  return 0;
}

/** Extracts a safe repository basename label without exposing parent host directories. */
export function deriveProjectLabel(rootPaths: readonly string[], dirHash: string): string {
  for (const rawPath of rootPaths) {
    const trimmed = rawPath.trim().replace(/[\\/]+$/, "");
    if (!trimmed) continue;
    const segments = trimmed.split(/[\\/]/).filter(Boolean);
    const last = segments.at(-1);
    if (!last) continue;
    const clean = last.replace(/[^A-Za-z0-9._-]/g, "").replace(/^\.+/, "");
    if (clean.length > 0 && clean.length <= 48) {
      return clean;
    }
  }
  return `project-${dirHash.slice(0, 8)}`;
}

/** Converts a project label into a URL-safe slug (`[a-z0-9._-]`). */
export function toProjectSlug(label: string, dirHash: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.length > 0 ? base.slice(0, 48) : `p-${dirHash.slice(0, 8)}`;
}

/** Derives a non-sensitive worktree badge (`main` or `wt-<shortHash>`). */
export function deriveWorktreeLabel(rootId: string | null, isPrimary: boolean): string {
  if (isPrimary) return "main";
  if (!rootId) return "wt-unknown";
  const cleaned = rootId.trim().replace(/[^A-Za-z0-9_-]/g, "");
  if (cleaned.startsWith("wt-") && cleaned.length > 3) {
    return `wt-${cleaned.slice(3, 11)}`;
  }
  return cleaned.length > 0 ? `wt-${cleaned.slice(0, 8)}` : "wt-unknown";
}

/** Scrubs accidental host absolute paths, email addresses, and API tokens from free text. */
export function sanitizeText(input: string): string {
  const capped = input.length > 4000 ? `${input.slice(0, 4000)}…` : input;
  return capped
    .replace(ABS_UNIX_PATH_RE, (full, pathToken: string) => {
      const prefix = full.slice(0, full.indexOf(pathToken));
      const trailingMatch = pathToken.match(/[\s"'`),:;]+$/);
      const suffix = trailingMatch ? trailingMatch[0] : "";
      return `${prefix}[local-path]${suffix}`;
    })
    .replace(ABS_WIN_PATH_RE, "[local-path]")
    .replace(EMAIL_RE, "[redacted-email]")
    .replace(SECRET_TOKEN_RE, "[redacted-token]");
}

/** Returns only clean repository-relative paths; drops absolute or parent-escaping paths. */
export function sanitizeRepoPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~") ||
    trimmed.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    trimmed.includes("..")
  ) {
    const parts = trimmed.split(/[\\/]/).filter(Boolean);
    const leaf = parts.at(-1);
    return leaf ? sanitizeText(leaf) : null;
  }
  return sanitizeText(trimmed);
}

/** Sanitizes an optional short metadata string (actor, owner, harness, model, branch). */
export function sanitizeMeta(raw: string | null | undefined, maxLen = 96): string | null {
  if (!raw) return null;
  const clean = sanitizeText(raw.trim());
  if (!clean) return null;
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

/** Validates a URL project slug parameter against a strict allowlist. */
export function isValidProjectSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug);
}

/** Converts a SQLite BLOB (`Uint8Array`) to lowercase hex. */
export function bytesToHex(bytes: Uint8Array | Buffer): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i] ?? 0;
    out += value.toString(16).padStart(2, "0");
  }
  return out;
}
