import { describe, expect, it } from "bun:test";
import { CELLS, FIELD, GENERATED, RUNS, TOTALS } from "../src/results/bench.generated.ts";
import { type Dataset, reduce } from "./results-data.ts";

/** Set to the audit's dataset.json to check the committed module against it. */
const source = process.env.ENGRAM_BENCH_DATASET;

const run = (over: Record<string, unknown>) => ({
  model: "glm",
  suite: "resume",
  arm: "scratch",
  case: "T1",
  rep: 1,
  tokens: 100,
  wall: 10,
  pass: true,
  timedOut: false,
  trap: false,
  ...over,
});
const cell = (over: Record<string, unknown>) => ({
  model: "glm",
  suite: "resume",
  arm: "scratch",
  n: 1,
  medTokens: 100,
  medWall: 10,
  pass: 1,
  lowN: false,
  vsScratch: { tokensPct: 0, tokensMWp: 1 },
  vsHandoff: null,
  ...over,
});
const claims = { "agy:claimed": 3, "pi:claimed": 2, "pi:released": 1 };
const fixture = {
  generated: "2026-12-02T00:00:00Z",
  round16: {
    runs: [
      run({ tokens: 300, pass: false, timedOut: true }),
      run({ tokens: 200, pass: false }),
      run({ trap: true }),
      run({ suite: "relay", model: "hy4" }),
    ],
    cells: [cell({}), cell({ suite: "relay", model: "hy4", lowN: true })],
    suiteTotals: [
      {
        suite: "resume",
        arm: "scratch",
        models: ["glm"],
        pass: 1,
        passN: 2,
        medTokensVsScratchPct: 0,
      },
    ],
  },
  field: {
    snapshotAt: "2026-12-02T00:00:00Z",
    runs: {
      byHarness: {
        antigravity: { firstPacketAt: "a", sinceFirstPacket: { runs: 4, briefed: 3 } },
        claude: {
          firstPacketAt: "b",
          sinceFirstPacketByKind: {
            main: { runs: 2, briefed: 1 },
            subagent: { runs: 9, briefed: 0 },
          },
        },
      },
    },
    claims: { events: claims, byClaim: { revoked: 3, expired: 1 }, range: ["x", "y"] },
  },
} as unknown as Dataset;

describe("the results data script", () => {
  it("drops trap runs and too-small cells, and marks timeouts as failures", () => {
    const bench = reduce(fixture);
    expect(bench.runs).toEqual([
      ["glm", "resume", "scratch", 200, 10, 0],
      ["glm", "resume", "scratch", 300, 10, -1],
    ]);
    expect(bench.cells.map((c) => c.lowN)).toEqual([false, true]);
    expect(bench.cells[0]?.p).toBeNull();
  });

  it("counts claims by outcome and briefing by harness", () => {
    const { field } = reduce(fixture);
    expect(field.leases).toEqual({
      claimed: 5,
      revoked: 3,
      expired: 1,
      released: 1,
      from: "x",
      to: "y",
    });
    expect(field.coverage.map((c) => [c.key, c.briefed, c.sessions])).toEqual([
      ["antigravity", 3, 4],
      ["claude-main", 1, 2],
      ["claude-subagent", 0, 9],
    ]);
  });

  it("ships only numbers and labels, never a path or a source name", async () => {
    const text = await Bun.file(
      new URL("../src/results/bench.generated.ts", import.meta.url),
    ).text();
    expect(text).not.toMatch(/\/(home|mnt|Users)\/|sources|\.jsonl|antigravity\/brain/);
  });
});

describe.skipIf(!source)("the committed module against dataset.json", () => {
  it("matches the dataset exactly", async () => {
    const bench = reduce((await Bun.file(source ?? "").json()) as Dataset);
    expect({
      generated: GENERATED,
      runs: RUNS,
      cells: CELLS,
      totals: TOTALS,
      field: FIELD,
    }).toEqual(bench);
  });

  it("holds the audited headline numbers", async () => {
    const data = (await Bun.file(source ?? "").json()) as {
      round16: {
        suiteTotals: {
          suite: string;
          arm: string;
          pass: number;
          passN: number;
          medTokensVsScratchPct: number;
        }[];
      };
    };
    const raw = (suite: string, arm: string) =>
      data.round16.suiteTotals.find((t) => t.suite === suite && t.arm === arm);
    for (const [suite, arm, change, passed, runs] of [
      ["discovery", "engram-1.6.0", -44.4, 48, 48],
      ["resume", "engram-1.6.0", -42.4, 34, 36],
      ["resume", "handoff", 51.9, 29, 36],
      ["coding", "engram-1.6.0", -37.2, 20, 24],
      ["coding", "scratch", 0, 16, 24],
    ] as const) {
      const shipped = TOTALS.find((t) => t.suite === suite && t.arm === arm);
      const audited = raw(suite, arm);
      expect([shipped?.change, shipped?.passed, shipped?.runs]).toEqual([change, passed, runs]);
      expect([audited?.medTokensVsScratchPct, audited?.pass, audited?.passN]).toEqual([
        change,
        passed,
        runs,
      ]);
    }
  });
});
