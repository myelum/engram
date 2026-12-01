import { describe, expect, it } from "bun:test";
import type { Arms, Cell, ModelRun } from "../lib/rounds.ts";
import { modelFor, whyMissing } from "./data.ts";

const cell: Cell = { tokens: 100, wallSeconds: 10, passed: 1, runs: 1 };

const model = (key: string, relay: Arms): ModelRun => ({
  key,
  name: key,
  short: key,
  version: "1.6.0",
  suites: { relay },
});

describe("the model shown for a task", () => {
  const onlyBaseline = model("a", { scratch: cell });
  const full = model("b", { engram: cell, scratch: cell });

  it("moves on from a model that has no engram runs of the task yet", () => {
    expect(modelFor([onlyBaseline, full], "relay", "a")).toBe("b");
  });

  it("moves on from a model that has no baseline to compare with", () => {
    const noBaseline = model("c", { engram: cell });
    expect(modelFor([noBaseline, full], "relay", "c")).toBe("b");
  });

  it("keeps a model that has them, or any model when none does", () => {
    expect(modelFor([onlyBaseline, full], "relay", "b")).toBe("b");
    expect(modelFor([onlyBaseline], "relay", "a")).toBe("a");
  });
});

describe("a model without numbers for a task", () => {
  it("is said to have too few runs, without blaming the setup that may well have run", () => {
    expect(whyMissing(model("c", { engram: cell }), "relay")).toBe(
      "c has too few runs of this task to show.",
    );
  });

  it("is told apart from the round that never ran the task", () => {
    const earlier: ModelRun = { ...model("d", {}), version: "1.5.0" };
    expect(whyMissing(earlier, "relay")).toBe("Hand over ran only in the 1.6.0 round.");
  });
});
