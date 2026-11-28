/**
 * Shared read-only API contract types between the Bun Engram server and React client.
 * Never includes raw host filesystem paths, emails, or credentials.
 */

export type PriorityScore = 0 | 1 | 2 | 3;
export type PriorityLabel = "P0" | "P1" | "P2" | "P3";
export type TicketStatus = "todo" | "doing" | "done";
export type TicketStage = "ready" | "doing" | "blocked" | "done";
export type MemoryKind = "invariant" | "decision" | "blocker" | "finding" | "file";

export type CacheStats = {
  readonly files: number;
  readonly symbols: number;
  readonly callSites: number;
  readonly bytes: number;
  readonly formatVersion: number;
  readonly worktreeCaches: number;
};

export type ProjectCounts = {
  readonly epics: number;
  readonly stories: number;
  readonly ready: number;
  readonly doing: number;
  readonly blocked: number;
  readonly done: number;
  readonly activeClaims: number;
  readonly memories: number;
  readonly pinnedMemories: number;
};

export type ProjectSummary = {
  readonly slug: string;
  readonly label: string;
  readonly projectId: string;
  readonly createdAt: number;
  readonly headSeq: number;
  readonly headHash: string;
  readonly headShort: string;
  readonly headAt: number;
  readonly headActor: string;
  readonly headMessage: string;
  readonly epoch: number;
  readonly worktreeCount: number;
  readonly openHandoffs: number;
  readonly ledgerBytes: number;
  readonly storageCapBytes: number;
  readonly cacheStats: CacheStats | null;
  readonly counts: ProjectCounts;
  readonly versionHash: string;
};

export type OverviewTotals = {
  readonly projects: number;
  readonly epics: number;
  readonly stories: number;
  readonly ready: number;
  readonly doing: number;
  readonly blocked: number;
  readonly done: number;
  readonly activeClaims: number;
  readonly openHandoffs: number;
  readonly indexedFiles: number;
  readonly indexedSymbols: number;
  readonly cacheBytes: number;
  readonly ledgerBytes: number;
};

export type OverviewPayload = {
  readonly serverTime: number;
  readonly projects: readonly ProjectSummary[];
  readonly totals: OverviewTotals;
};

export type ActiveClaimItem = {
  readonly claimId: number;
  readonly epoch: number;
  readonly story: string;
  readonly storyTitle: string | null;
  readonly run: string;
  readonly turn: string;
  readonly session: string;
  readonly harness: string;
  readonly model: string;
  readonly worktree: string;
  readonly leaseMode: string;
  readonly lastHeartbeatAt: number;
  readonly expiresAt: number;
  readonly beatSeq: number;
  readonly lastBeatModel: string | null;
  readonly ttlRemainingSec: number;
  readonly ttlTotalSec: number;
};

export type EpicItem = {
  readonly id: string;
  readonly title: string;
  readonly storyCount: number;
  readonly readyCount: number;
  readonly doingCount: number;
  readonly blockedCount: number;
  readonly doneCount: number;
};

export type StoryItem = {
  readonly id: string;
  readonly epic: string;
  readonly title: string;
  readonly priority: PriorityScore;
  readonly priorityLabel: PriorityLabel;
  readonly status: TicketStatus;
  readonly stage: TicketStage;
  readonly isBlocked: boolean;
  readonly owner: string | null;
  readonly acceptance: string | null;
  readonly requires: readonly string[];
  readonly blocks: readonly string[];
  readonly activeClaim: ActiveClaimItem | null;
};

export type EdgeItem = {
  readonly story: string;
  readonly requires: string;
};

export type ActivityEventItem = {
  readonly eventId: number;
  readonly kind: string;
  readonly at: number;
  readonly snapshotShort: string;
  readonly story: string | null;
  readonly storyTitle: string | null;
  readonly epoch: number;
  readonly claimId: number | null;
  readonly run: string | null;
  readonly turn: string | null;
  readonly harness: string | null;
  readonly model: string | null;
  readonly worktree: string | null;
  readonly expiresAt: number | null;
  readonly beatCount: number | null;
};

export type HandoffItem = {
  readonly handoffId: number;
  readonly createdAt: number;
  readonly snapshotShort: string;
  readonly snapshotDrifted: boolean;
  readonly epoch: number;
  readonly story: string | null;
  readonly branch: string | null;
  readonly harness: string | null;
  readonly model: string | null;
  readonly tokenCount: number | null;
  readonly summary: string;
  readonly completed: readonly string[];
  readonly nextSteps: readonly string[];
  readonly touchedFiles: readonly string[];
  readonly openQuestions: readonly string[];
  readonly verification: string | null;
  readonly notes: string | null;
  readonly supersedesId: number | null;
  readonly resolvedAt: number | null;
  readonly isOpen: boolean;
};

export type MemoryItem = {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly story: string | null;
  readonly pinned: boolean;
  readonly lastTouch: number;
  readonly origin: string;
  readonly verificationStatus: string;
  readonly evidencePath: string | null;
  readonly evidenceSymbol: string | null;
  readonly heat: number;
};

export type SnapshotItem = {
  readonly seq: number;
  readonly hash: string;
  readonly shortHash: string;
  readonly at: number;
  readonly actor: string;
  readonly message: string;
};

export type ProjectDetailPayload = {
  readonly serverTime: number;
  readonly project: ProjectSummary;
  readonly worktrees: readonly string[];
  readonly snapshots: readonly SnapshotItem[];
  readonly epics: readonly EpicItem[];
  readonly stories: readonly StoryItem[];
  readonly edges: readonly EdgeItem[];
  readonly activeClaims: readonly ActiveClaimItem[];
  readonly recentActivity: readonly ActivityEventItem[];
  readonly handoffs: readonly HandoffItem[];
  readonly memories: readonly MemoryItem[];
  readonly versionHash: string;
};

export type StreamSnapshotEvent = {
  readonly serverTime: number;
  readonly overview: OverviewPayload;
  readonly detail: ProjectDetailPayload | null;
};
