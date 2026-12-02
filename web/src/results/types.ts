/** The shapes of the generated benchmark module: round 1.6 runs, medians and the field snapshot. */

/** A model of the 1.6 round. */
export type ModelId = "glm" | "deepseek" | "hy4" | "muse";
/** A task: resume a session, find code, fix a bug, or finish a bug another agent started. */
export type SuiteId = "resume" | "discovery" | "coding" | "relay";
/** A compared setup. On Hand over, `scratch` is the plain notes file the first agent leaves. */
export type ArmId = "scratch" | "handoff" | "engram-1.4.0" | "engram-1.5.0" | "engram-1.6.0";
/** How a run ended: 1 passed, 0 failed, -1 stopped at the time limit (a failure). */
export type Outcome = 1 | 0 | -1;

/** One run: model, task, setup, prompt tokens, wall seconds and outcome. */
export type Run = readonly [ModelId, SuiteId, ArmId, number, number, Outcome];

/** One setup's medians for one model and task, with its change against the baselines. */
export type Cell = {
  readonly model: ModelId;
  readonly suite: SuiteId;
  readonly arm: ArmId;
  readonly runs: number;
  readonly tokens: number;
  readonly wall: number;
  readonly passed: number;
  /** Too few matched runs to chart (Hy4's one hand-over per setup). */
  readonly lowN: boolean;
  /** Median tokens against the same model's baseline, in percent. */
  readonly vsScratch: number;
  /** Mann-Whitney p of run tokens against the baseline; null when untested. */
  readonly p: number | null;
  /** Median tokens against the written handoff, in percent; null where the task has none. */
  readonly vsHandoff: number | null;
};

/** One setup's passes on one task over every model, and the median of the models' changes. */
export type Total = {
  readonly suite: SuiteId;
  readonly arm: ArmId;
  readonly models: number;
  readonly passed: number;
  readonly runs: number;
  /** Median over models of each model's token change against its baseline, in percent. */
  readonly change: number;
};

/** Sessions that got the automatic briefing since its hook went live in that harness. */
export type Coverage = {
  readonly key: "antigravity" | "claude-main" | "claude-subagent";
  readonly briefed: number;
  readonly sessions: number;
  /** When the first briefing was sent, ISO UTC. */
  readonly since: string;
};

/** What happened to every claim (lease) an agent took on a task. */
export type Leases = {
  readonly claimed: number;
  readonly revoked: number;
  readonly expired: number;
  readonly released: number;
  readonly from: string;
  readonly to: string;
};

/** The field snapshot: counted from the ledgers and run logs, with no control group. */
export type Field = {
  readonly snapshotAt: string;
  readonly coverage: readonly Coverage[];
  readonly leases: Leases;
};
