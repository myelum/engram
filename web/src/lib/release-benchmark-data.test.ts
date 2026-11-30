/** The 1.4.0 vs 1.5.0 data must match the table published in docs/BENCHMARK-REPORT.md. */

import { describe, expect, it } from "bun:test";
import {
  getReleaseSuite,
  RELEASE_SUITES,
  type ReleaseArm,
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
