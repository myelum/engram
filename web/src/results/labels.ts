/** Names and orders for the results charts: tasks, setups and models, as a reader sees them. */

import type { ArmId, ModelId, SuiteId } from "./types.ts";

/** A task with its tab label and the 1.6 round's time limit in seconds. */
export type Suite = { readonly id: SuiteId; readonly label: string; readonly limit: number };

/** The tasks in tab order. */
export const SUITES: readonly Suite[] = [
  { id: "resume", label: "Resume", limit: 120 },
  { id: "discovery", label: "Find code", limit: 120 },
  { id: "coding", label: "Fix a bug", limit: 360 },
  { id: "relay", label: "Hand over", limit: 360 },
];

/** A model with its full and short names. */
export type Model = { readonly id: ModelId; readonly name: string; readonly short: string };

/** The 1.6 round's models in menu order. */
export const MODELS: readonly Model[] = [
  { id: "glm", name: "GLM 5.3", short: "GLM" },
  { id: "deepseek", name: "DeepSeek v4.1 Flash", short: "DeepSeek" },
  { id: "hy4", name: "Hy4", short: "Hy4" },
  { id: "muse", name: "Muse Spark 1.3", short: "Muse" },
];

/** Setups top to bottom: the baselines, then engram releases oldest to newest. */
export const ARMS: readonly ArmId[] = [
  "scratch",
  "handoff",
  "engram-1.4.0",
  "engram-1.5.0",
  "engram-1.6.0",
];

/** The engram releases, oldest first. */
export const RELEASES = ["engram-1.4.0", "engram-1.5.0", "engram-1.6.0"] as const;

/** The newest release, the one the headline figures describe. */
export const NEWEST: ArmId = "engram-1.6.0";

/** A setup's name on a task. On Hand over the baseline is the notes file the first agent leaves. */
export function armName(arm: ArmId, suite: SuiteId): string {
  if (arm === "scratch") return suite === "relay" ? "Notes file" : "From scratch";
  if (arm === "handoff") return "Written handoff";
  return arm.replace("-", " ");
}

/** The baseline after "against", per task. */
export const baselineName = (suite: SuiteId): string =>
  suite === "relay" ? "the notes file" : "starting from scratch";

/** A model's full name; throws for an unknown id. */
export function modelName(id: ModelId): string {
  const model = MODELS.find((m) => m.id === id);
  if (!model) throw new Error(`unknown model ${id}`);
  return model.name;
}

/** A task's tab label; throws for an unknown id. */
export function suiteLabel(id: SuiteId): string {
  const suite = SUITES.find((s) => s.id === id);
  if (!suite) throw new Error(`unknown task ${id}`);
  return suite.label;
}
