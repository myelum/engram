/** The 1.4.0 vs 1.5.0 data must match the table published in docs/BENCHMARK-REPORT.md. */

import { describe, expect, it } from "bun:test";
import {
  getReleaseSuite,
  passingCodingResults,
  RELEASE_READINGS,
  RELEASE_SUITES,
  type ReleaseArm,
  releaseModelResults,
  releaseRunCount,
} from "./release-benchmark-data.ts";

const REPORT = new URL("../../../docs/BENCHMARK-REPORT.md", import.meta.url);

const REPORT_ARMS: Readonly<Record<string, ReleaseArm>> = {
  scratch: "scratch",
  handoff: "handoff",
  "engram 1.4.0": "previous",
  "engram 1.5.0": "engram",
};

/** The rows of section 11.1: suite, arm, passes, tokens and wall time. */
async function reportRows(): Promise<string[]> {
  const text = await Bun.file(REPORT).text();
  const section = text.split("### 11.1")[1]?.split("### 11.2")[0] ?? "";
  return section
    .split("\n")
    .filter((line) => /^\| (resume|discovery|coding) /.test(line))
    .map((line) => {
      const [suite = "", arm = "", pass = "", tokens = "", , wall = ""] = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.replaceAll("*", "").trim());
      const key = REPORT_ARMS[arm];
      return `${suite} ${key} ${pass} ${tokens.replaceAll(",", "")} ${Number.parseFloat(wall)}`;
    })
    .sort();
}

describe("1.4.0 vs 1.5.0 release data", () => {
  it("matches every row of the published report", async () => {
    const rows = RELEASE_SUITES.flatMap((suite) =>
      suite.results.map(
        (row) =>
          `${suite.id} ${row.arm} ${row.passed}/${row.runs} ${row.tokens} ${row.wallSeconds}`,
      ),
    ).sort();
    expect(rows).toEqual(await reportRows());
  });

  it("counts 192 runs", () => {
    expect(releaseRunCount()).toBe(192);
  });

  it("has no written handoff for code finding, and one for the other suites", () => {
    expect(getReleaseSuite("discovery").results.map((row) => row.arm)).toEqual([
      "engram",
      "previous",
      "scratch",
    ]);
    for (const id of ["resume", "coding"] as const) {
      expect(getReleaseSuite(id).results.map((row) => row.arm)).toEqual([
        "engram",
        "previous",
        "handoff",
        "scratch",
      ]);
    }
  });
});

/** "resume qwen scratch 16520 9/9" for every model cell of section 11.2. */
async function reportModelRows(): Promise<string[]> {
  const text = await Bun.file(REPORT).text();
  const section = text.split("### 11.2")[1]?.split("### 11.3")[0] ?? "";
  const arms: readonly ReleaseArm[] = ["scratch", "handoff", "previous", "engram"];
  return section
    .split("\n")
    .filter((line) => /^\| (resume|discovery|coding) /.test(line))
    .flatMap((line) => {
      const [name = "", ...cells] = line.split("|").slice(1, -1);
      const [suite = "", model = ""] = name.trim().toLowerCase().split(" · ");
      return cells.flatMap((cell, i) => {
        const found = cell.trim().match(/^([\d,]+) \((\d+\/\d+)\)$/);
        return found
          ? [`${suite} ${model} ${arms[i]} ${found[1]?.replaceAll(",", "")} ${found[2]}`]
          : [];
      });
    })
    .sort();
}

/** "coding deepseek scratch 108.0 s" for every wall-time cell of section 11.2. */
async function reportModelWalls(): Promise<string[]> {
  const text = await Bun.file(REPORT).text();
  const section = text.split("### 11.2")[1]?.split("### 11.3")[0] ?? "";
  const arms: readonly ReleaseArm[] = ["scratch", "handoff", "previous", "engram"];
  return section
    .split("\n")
    .filter((line) => /^\| (resume|discovery|coding) /.test(line))
    .flatMap((line) => {
      const [name = "", ...cells] = line.split("|").slice(1, -1);
      const [suite = "", model = ""] = name.trim().toLowerCase().split(" · ");
      return cells.flatMap((cell, i) => {
        const wall = cell.trim();
        return /^\d+\.\d s$/.test(wall) ? [`${suite} ${model} ${arms[i]} ${wall}`] : [];
      });
    })
    .sort();
}

describe("per-model release data", () => {
  const all = RELEASE_SUITES.flatMap((suite) =>
    releaseModelResults(suite.id).map((row) => ({ suite: suite.id, ...row })),
  );

  it("matches the tokens and passes of report section 11.2", async () => {
    const rows = all
      .map((r) => `${r.suite} ${r.model} ${r.arm} ${r.tokens} ${r.passed}/${r.runs}`)
      .sort();
    expect(rows).toEqual(await reportModelRows());
  });

  it("has every shown wall time in report section 11.2", async () => {
    const shown = all
      .map((r) => `${r.suite} ${r.model} ${r.arm} ${r.wallSeconds.toFixed(1)} s`)
      .sort();
    expect(await reportModelWalls()).toEqual(shown);
  });

  // Medians of wall_s in the isolated runs.jsonl (2026-11-30), as summary.md prints them.
  it("pins the per-model median wall times", () => {
    const walls = all.map((r) => `${r.suite} ${r.model} ${r.arm} ${r.wallSeconds}`);
    expect(walls).toEqual([
      "resume deepseek engram 16.7",
      "resume deepseek previous 18.2",
      "resume deepseek handoff 16.4",
      "resume deepseek scratch 22.9",
      "resume qwen engram 13.5",
      "resume qwen previous 18.7",
      "resume qwen handoff 23.3",
      "resume qwen scratch 22.7",
      "discovery deepseek engram 10.9",
      "discovery deepseek previous 21.4",
      "discovery deepseek scratch 9.2",
      "discovery qwen engram 14.6",
      "discovery qwen previous 39.3",
      "discovery qwen scratch 14.4",
      "coding deepseek engram 83.5",
      "coding deepseek previous 69.8",
      "coding deepseek handoff 85.2",
      "coding deepseek scratch 108",
      "coding qwen engram 153.7",
      "coding qwen previous 209.9",
      "coding qwen handoff 192.4",
      "coding qwen scratch 216.6",
    ]);
  });
});

describe("readings", () => {
  // Quoting the rounded rows avoids a second rounding that a reader cannot reproduce.
  it("quotes the resume times exactly as the rows under it show them", () => {
    const shown = (arm: ReleaseArm) =>
      releaseModelResults("resume")
        .find((row) => row.model === "deepseek" && row.arm === arm)
        ?.wallSeconds.toFixed(1);
    expect(RELEASE_READINGS.resume).toContain(
      `written handoff finished sooner: ${shown("handoff")} s against ${shown("engram")} s.`,
    );
  });
});

/** "qwen scratch 5/6 340282 211.3" for every row of the passing-run table in section 11.2. */
async function reportPassingRows(): Promise<string[]> {
  const text = await Bun.file(REPORT).text();
  const section = text.split("### 11.2")[1]?.split("### 11.3")[0] ?? "";
  return section
    .split("\n")
    .filter((line) => /^\| (both|DeepSeek|Qwen) \|/.test(line))
    .map((line) => {
      const [view = "", arm = "", pass = "", tokens = "", wall = ""] = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());
      const key = REPORT_ARMS[arm];
      return `${view.toLowerCase()} ${key} ${pass} ${tokens.replaceAll(",", "")} ${Number.parseFloat(wall)}`;
    })
    .sort();
}

describe("passing-run coding data", () => {
  it("matches the passing-run table of report section 11.2", async () => {
    const rows = (["both", "deepseek", "qwen"] as const).flatMap((view) =>
      passingCodingResults(view).map(
        (r) => `${view} ${r.arm} ${r.passed}/${r.runs} ${r.tokens} ${r.wallSeconds}`,
      ),
    );
    expect(await reportPassingRows()).toEqual(rows.sort());
  });

  // Medians of the passing runs in the isolated runs.jsonl (2026-11-30).
  it("pins tokens and wall time for each view and arm", () => {
    const rows = (["both", "deepseek", "qwen"] as const).flatMap((view) =>
      passingCodingResults(view).map(
        (r) => `${view} ${r.arm} ${r.passed}/${r.runs} ${r.tokens} ${r.wallSeconds}`,
      ),
    );
    expect(rows).toEqual([
      "both engram 10/12 194737 104.2",
      "both previous 12/12 200681 131.4",
      "both handoff 10/12 225025 116.8",
      "both scratch 11/12 340282 160.6",
      "deepseek engram 5/6 191734 74",
      "deepseek previous 6/6 150578 69.8",
      "deepseek handoff 6/6 220413 85.2",
      "deepseek scratch 6/6 314590 108",
      "qwen engram 5/6 197740 139",
      "qwen previous 6/6 256310 209.9",
      "qwen handoff 4/6 225025 149.7",
      "qwen scratch 5/6 340282 211.3",
    ]);
  });

  it("keeps the all-runs figure exactly where a run failed", () => {
    for (const view of ["both", "deepseek", "qwen"] as const) {
      for (const row of passingCodingResults(view)) {
        expect(row.allRunsTokens !== undefined).toBe(row.passed < row.runs);
      }
    }
  });
});
