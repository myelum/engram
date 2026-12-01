/** Words and small data shared by the chapters. Every claim here follows the repository docs. */

import type { PacketPart } from "./tiles.ts";

export const REPO_URL = "https://github.com/trykA123/engram";
export const ARCHITECTURE_URL = `${REPO_URL}/blob/main/docs/ARCHITECTURE.md`;

export const CHAPTERS = [
  { id: "amnesia", label: "The problem" },
  { id: "ledger", label: "Ledger" },
  { id: "heat", label: "Heat" },
  { id: "handoff", label: "Handoff" },
  { id: "trust", label: "Trust" },
  { id: "evidence", label: "Benchmarks" },
  { id: "releases", label: "Releases" },
] as const;

export type PacketMode = "boot" | "resume" | "brief";

export type PacketSpec = {
  readonly id: PacketMode;
  readonly command: string;
  readonly summary: string;
  readonly parts: readonly PacketPart[];
};

const part = (id: string, label: string, tokens: number, heat: number): PacketPart => ({
  id,
  label,
  tokens,
  heat,
});

export const PACKETS: readonly PacketSpec[] = [
  {
    id: "boot",
    command: "engram boot",
    summary:
      "Orients a fresh session: pinned invariants, up to five ready stories, the latest handoff and the warmest memories.",
    parts: [
      part("pins", "Pinned invariants", 182, 1),
      part("hot", "Warm memories", 640, 0.8),
      part("handoff", "Latest handoff", 600, 0.6),
      part("ready", "Ready stories", 460, 0.4),
      part("frame", "Envelope and focus", 120, -1),
    ],
  },
  {
    id: "resume",
    command: "engram resume --story S42",
    summary:
      "Compares the saved handoff baseline with your live files. A check whose files changed is marked needs_recheck.",
    parts: [
      part("pins", "Pinned and scoped rules", 360, 1),
      part("drift", "Checks to run again", 260, 0.8),
      part("handoff", "Handoff notes", 600, 0.6),
      part("baseline", "Baseline: HEAD and file hashes", 380, 0.4),
      part("deps", "Dependency changes", 140, 0.2),
      part("frame", "Envelope and story", 170, -1),
    ],
  },
  {
    id: "brief",
    command: "engram brief --story S42 --markdown",
    summary:
      "Writes the work order for a delegated agent: the goal, only the rules for the paths it touches, and the evidence expected back.",
    parts: [
      part("rules", "Rules for these paths", 310, 1),
      part("goal", "Goal and acceptance", 260, 0.8),
      part("files", "Input files", 240, 0.6),
      part("drift", "Check drift", 220, 0.4),
      part("evidence", "Expected evidence", 170, 0.2),
      part("frame", "Envelope", 120, -1),
    ],
  },
];

export const HARNESSES = ["Claude Code", "Codex", "Pi", "Antigravity"] as const;

export type Release = {
  readonly version: string;
  readonly title: string;
  readonly detail: string;
};

export type PlannedRelease = {
  readonly version: string;
  readonly items: readonly string[];
};

/**
 * Shipped releases, oldest first. Releasing means editing this list and `PLANNED`, nothing else:
 * the row's columns, bands and canvas follow (`release-columns.ts`).
 */
export const RELEASES: readonly Release[] = [
  {
    version: "1.0",
    title: "A ledger you can check",
    detail:
      "SHA-256 snapshots, verified code recall, fenced leases, one contract over CLI and MCP.",
  },
  {
    version: "1.1",
    title: "Indexing in seconds",
    detail:
      "Cold index 70.2 s to 6.45 s. Warm index 19.1 s to 0.22 s. Code cache 193 MiB to 53 MiB.",
  },
  {
    version: "1.2",
    title: "Room to say more",
    detail:
      "The default boot packet grows from 499 to 4,096 tokens, with up to five ready stories.",
  },
  {
    version: "1.3",
    title: "Knows what drifted",
    detail: "resume compares each handoff baseline with live files and dependencies.",
  },
  {
    version: "1.4",
    title: "A work order per agent",
    detail: "Rules scoped to paths, and brief for delegated agents.",
  },
  {
    version: "1.5",
    title: "Fits where you work",
    detail:
      "Notes arrive at session start, recall finds names by their parts, and reads work inside sandboxes.",
  },
  {
    version: "1.6",
    title: "Arrives with the work",
    detail:
      "brief starts from a task or your changes. With the adapters, a file’s notes arrive as an agent works on it, and changed work gets a checkpoint. Shipping now.",
  },
];

/**
 * The announced next release: its ring stays empty until it moves into `RELEASES`. `undefined`
 * while none is announced, and the row then ends at the newest release.
 */
export const PLANNED: PlannedRelease | undefined = undefined;

export const QUICK_START: readonly { readonly command: string; readonly note: string }[] = [
  { command: "cargo build --release", note: "One Rust binary." },
  { command: "engram init", note: "Registers this repository and creates its ledger." },
  { command: "engram index --all", note: "Builds the code index for this worktree." },
  { command: "engram boot", note: "Orients your next session." },
];
