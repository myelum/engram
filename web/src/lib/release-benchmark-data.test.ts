/** The 1.4.0 vs 1.5.0 data must match the table published in docs/BENCHMARK-REPORT.md. */

import { describe, expect, it } from "bun:test";
import {
  getReleaseSuite,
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

  // Not in the report: medians of wall_s in the isolated runs.jsonl (2026-11-30), as summary.md prints them.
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
