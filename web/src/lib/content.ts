/** Words and small data shared by the chapters. Every claim here follows the repository docs. */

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
 * Shipped releases, oldest first. Releasing means editing this list and `PLANNED`, nothing else.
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
