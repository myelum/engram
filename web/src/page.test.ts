/** The numbers written into index.html must follow the data modules they come from. */

import { describe, expect, it } from "bun:test";
import type { MemoryKind } from "../server/types.ts";
import { INDEXING_ROWS } from "./lib/benchmark-data.ts";
import { REPO_URL } from "./lib/content.ts";
import { computeHeatAtDay, HEAT_FLOOR } from "./lib/heat-model.ts";
import { CELLS, FIELD } from "./results/bench.generated.ts";
import { MODELS, NEWEST } from "./results/labels.ts";
import { gapsLine, lossLine, totalOf } from "./results/stats.ts";
import type { ArmId, Cell, SuiteId } from "./results/types.ts";

const page = await Bun.file(new URL("../index.html", import.meta.url)).text();
const sectionScript = await Bun.file(new URL("./results/section.ts", import.meta.url)).text();

/** Shapes that must never be committed: local paths, e-mail addresses, full git hashes, GitHub owners (REPO_URL is stripped first). */
const LEAK_PATTERNS =
  /\/(?:mnt|home|Users)\/|\b[A-Za-z]:\\\w|[\w.+-]+@[\w-]+\.[a-z]{2,}|\b[0-9a-f]{40}\b|github\.com\/[\w.-]+/i;

/** Files whose 40-char hashes are blob hashes of synthetic demo text, not commits. */
const HASH_FIXTURES = new Set(["src/hero/demo-source.test.ts"]);

/** Width of the "how long a note stays" axis, in days. */
const AXIS_DAYS = 540;

const SHELF_KINDS: readonly (readonly [string, MemoryKind])[] = [
  ["Rule", "invariant"],
  ["Decision", "decision"],
  ["Finding", "finding"],
  ["Open blocker", "blocker"],
  ["File pointer", "file"],
];

/** The last whole minute, in days, at which an unpinned note of this kind is still sent. */
function daysInBriefing(kind: MemoryKind): number {
  const note = {
    id: kind,
    kind,
    initialAgeDays: 0,
    pinned: false,
    tokens: 1,
    text: "",
    evidence: "",
  };
  let low = 0;
  let high = AXIS_DAYS * 1440;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (computeHeatAtDay(note, mid / 1440) >= HEAT_FLOOR) low = mid;
    else high = mid - 1;
  }
  return low / 1440;
}

describe("the briefing shelf", () => {
  it("gives each kind of note the time the heat model allows", () => {
    for (const [name, kind] of SHELF_KINDS) {
      const days = Math.round(daysInBriefing(kind));
      const share = days / AXIS_DAYS;
      const row = page.match(
        new RegExp(
          `<li style="--t:([\\d.]+)" title="Up to (\\d+) days"><p><b>${name}</b>.*?--d:([\\d.]+)%`,
        ),
      );
      expect([name, row?.[2]]).toEqual([name, String(days)]);
      expect(Number(row?.[1])).toBeCloseTo(share, 3);
      expect(Number(row?.[3])).toBeCloseTo(share * 100, 1);
    }
  });
});

/** The newest release's cell for a model and task; throws when the data lacks it. */
function cellOf(model: string, suite: SuiteId, arm: ArmId = NEWEST): Cell {
  const cell = CELLS.find((c) => c.model === model && c.suite === suite && c.arm === arm);
  if (!cell) throw new Error(`no ${arm} runs of ${suite} for ${model}`);
  return cell;
}

/** Passed and run counts of a setup over every model. */
const passes = (suite: SuiteId, arm: ArmId) => {
  const { passed, runs } = totalOf(suite, arm);
  return [passed, runs] as const;
};

const section = (id: string) =>
  page.match(new RegExp(`<section class="band" id="${id}">[\\s\\S]*?</section>`))?.[0] ?? "";

describe("what the headline medians hide", () => {
  it("names the model that read more and the setups that passed as much or more", () => {
    const hy4 = cellOf("hy4", "resume").vsScratch;
    expect(hy4).toBeGreaterThan(5);
    for (const model of ["glm", "deepseek", "muse"])
      expect(cellOf(model, "resume").vsScratch).toBeLessThanOrEqual(5);
    expect(page).toContain(`Resuming, Hy4 read ${Math.round(hy4)}% more`);
    const [resumed, runs] = passes("resume", NEWEST);
    expect(passes("resume", "scratch")[0]).toBe(resumed);
    const [older] = passes("resume", "engram-1.4.0");
    const [previous] = passes("resume", "engram-1.5.0");
    expect(Math.min(older, previous)).toBeGreaterThan(resumed);
    expect(page).toContain(
      `engram passed ${resumed} of ${runs} runs, as many as from scratch but fewer than 1.5.0 (${previous}) and 1.4.0 (${older}).`,
    );
    const [noted, fixes] = passes("coding", "handoff");
    expect(page).toContain(`A written handoff passed ${noted} of ${fixes} bug fixes.`);
  });

  it("says up front that a notes file beat engram at the hand-over", () => {
    const measured = MODELS.filter((m) => !cellOf(m.id, "relay").lowN);
    expect(measured).toHaveLength(3);
    for (const { id } of measured) expect(cellOf(id, "relay").vsScratch).toBeGreaterThan(5);
    const [passed, runs] = passes("relay", NEWEST);
    expect(passes("relay", "scratch")).toEqual([runs, runs]);
    expect(page).toContain(
      `Handing over, engram read more than a plain notes file with all three models measured there, and passed ${passed} of ${runs} runs; the notes file passed all ${runs}.`,
    );
  });
});

describe("the headline figures", () => {
  it("states the token savings against starting from scratch", () => {
    const saving = (suite: SuiteId) => -Math.round(totalOf(suite, NEWEST).change);
    expect(saving("resume")).toBeGreaterThan(0);
    expect(saving("coding")).toBeGreaterThan(0);
    expect(page).toContain(`to resume a task</dt><dd>${saving("resume")}%</dd>`);
    expect(page).toContain(`to fix a real bug</dt><dd>${saving("coding")}%</dd>`);
  });

  it("states the pass counts, losses included", () => {
    const [fixed, fixRuns] = passes("coding", NEWEST);
    const [fresh, freshRuns] = passes("coding", "scratch");
    expect(page).toContain(
      `against ${fresh}/${freshRuns} from scratch</dt><dd>${fixed}/${fixRuns}</dd>`,
    );
  });

  it("shows what the medians hide beside them, with no click", () => {
    const hero = page.match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? "";
    const figures = hero.indexOf('<dl class="figures">');
    const hide = hero.indexOf("Resuming, Hy4 read");
    expect(figures).toBeGreaterThan(-1);
    expect(hide).toBeGreaterThan(figures);
    expect(hero.slice(figures, hide)).not.toContain("<details");
    expect(hero).toContain('<a href="#losses">Every loss</a>');
    expect(section("results")).toContain('id="losses"');
  });

  it("names the release whose brief the demo prints", () => {
    const version = NEWEST.replace("engram-", "");
    expect(page).toMatch(new RegExp(`\\$ engram brief <span class="cmt"># ${version}</span>`));
  });

  it("states the indexing times in the trust claims", () => {
    const [first, repeat] = INDEXING_ROWS.map(({ time }) => Number(time.split(" ")[0]));
    expect(page).toContain(`${first?.toFixed(1)} s first index, ${repeat} s after`);
  });
});

describe("the results section", () => {
  const results = section("results");

  it("says how many models ran, and how many runs a cell holds at most", () => {
    expect(new Set(CELLS.map((c) => c.model)).size).toBe(4);
    expect(results).toContain("Four models did the same tasks");
  });

  it("writes the significance line from the data, and keeps the no-script copy equal to it", () => {
    const charted = CELLS.filter((c) => c.arm === NEWEST && !c.lowN);
    const clear = charted.filter((c) => c.p !== null && c.p < 0.05);
    const fixes = clear.filter((c) => c.suite === "coding").map((c) => c.model);
    expect(fixes).toEqual(["muse"]);
    const most = Math.max(...CELLS.map((c) => c.runs));
    expect(gapsLine()).toBe(
      `At most ${most} runs per model, task and setup: ${clear.length} of ${charted.length} engram 1.6.0 gaps reach p<.05, and on bug fixes only Muse's does.`,
    );
    // Without script the bullet reads the same words; the script then rewrites it from the data.
    const written = results.match(/<li id="method-gaps">([^<]*)<\/li>/)?.[1] ?? "";
    expect(written.replaceAll("&lt;", "<").replaceAll("&amp;", "&")).toBe(gapsLine());
    expect(sectionScript).toContain('byId("method-gaps").textContent = gapsLine()');
  });

  it("keeps the no-script loss line equal to the one written from the data", () => {
    const written = results.match(/<p class="rs-loss" id="loss-line">([^<]*)<\/p>/)?.[1] ?? "";
    expect(written.replaceAll("&lt;", "<").replaceAll("&amp;", "&")).toBe(lossLine(3));
    expect(sectionScript).toContain('byId("loss-line").textContent = lossLine(3)');
  });

  it("keeps the method and its limits one click away, in five lines at most", () => {
    const method = results.match(/<details>[\s\S]*?<\/details>/)?.[0] ?? "";
    expect(method).toContain("<summary>Method and limits</summary>");
    expect(method.match(/<li>/g)?.length ?? 0).toBeLessThanOrEqual(5);
    for (const limit of [
      "no control group",
      "side by side",
      "never ran as real binaries",
      "between rounds",
    ])
      expect(method).toContain(limit);
    expect(method).toContain("Medians include failed runs");
  });

  it("has a task tablist with one selected tab, each pointing at its panel", () => {
    const tabs = results.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
    expect(tabs).toHaveLength(4);
    expect(tabs.filter((tab) => tab.includes('aria-selected="true"'))).toHaveLength(1);
    expect(tabs.filter((tab) => tab.includes('tabindex="0"'))).toHaveLength(1);
    for (const tab of tabs) expect(tab).toContain('aria-controls="strip-panel"');
    expect(results).toContain('role="tabpanel" id="strip-panel" aria-labelledby="task-resume"');
    expect(results).toMatch(/<label class="rs-model">.*<select id="strip-model">/);
  });

  it("gives every chart a table view", () => {
    const toggles = results.match(/<button class="rs-view"[^>]*aria-controls="([a-z-]+)"/g) ?? [];
    expect(toggles).toHaveLength(3);
    for (const id of ["strip-table", "release-table", "heat-table"]) {
      expect(results).toContain(`aria-controls="${id}"`);
      expect(results).toContain(`<div id="${id}" data-view="table" hidden></div>`);
    }
    expect(results).not.toContain("<canvas");
  });

  it("drops the unsupported claims: no ablation runs as releases, no projection", () => {
    expect(page).not.toMatch(/105 runs|engram 1\.0 to 1\.4|[Pp]rojected|PROJECTION|2\.70B/);
    expect(page).not.toMatch(/\$\d/);
  });
});

describe("the field section", () => {
  const field = section("field");
  const results = section("results");

  it("renders after the results, as its own section", () => {
    expect(field).not.toBe("");
    expect(page.indexOf('id="field"')).toBeGreaterThan(page.indexOf('id="results"'));
    expect(results).not.toContain('id="field"');
    expect(results).not.toContain("fd-");
  });

  it("says plainly that it is no savings claim, and why", () => {
    expect(field).toContain("<b>No savings claim: there is no control group.</b>");
    expect(field).toContain("not a benchmark");
  });

  it("shows briefing coverage and claim outcomes, and reads the claims in one line", () => {
    expect(field).toContain('<ul class="fd-cover" id="fd-cover"></ul>');
    expect(field).toContain('<div class="fd-bar" id="fd-bar" role="img"></div>');
    expect(field).toContain("Agents drop claims by walking away, not by saying so.");
    expect(FIELD.leases.released).toBe(0);
    expect(FIELD.leases.revoked + FIELD.leases.expired).toBe(FIELD.leases.claimed);
    expect(field).toContain('id="fd-stamp"');
  });

  it("leaks no private path, address, hash or handle", () => {
    expect(field).not.toMatch(LEAK_PATTERNS);
    expect(field).not.toMatch(/\b[0-9a-f]{7,40}\b/i);
  });
});

const css = (name: string) => Bun.file(new URL(`./styles/${name}.css`, import.meta.url)).text();
const [tokens, texture] = await Promise.all([css("tokens"), css("texture")]);

describe("the textured-gradient styles", () => {
  it("defines the five-stop Bauhaus ramp and the texture strengths in dark and light", () => {
    for (const token of [
      "--grad-0",
      "--grad-4",
      "--tex-ink",
      "--tex-hero",
      "--tex-chrome",
      "--edge",
    ]) {
      expect(tokens.split(`${token}:`).length - 1).toBeGreaterThanOrEqual(3);
    }
    expect(tokens).toContain("@media (prefers-color-scheme: light)");
    expect(tokens).toContain(':root[data-theme="light"]');
  });

  it("draws static masks only, with no filter, animation or blend", () => {
    expect(texture).toContain("--tex-herringbone");
    expect(texture).not.toMatch(/feTurbulence|@keyframes|animation|mix-blend-mode/);
  });

  it("falls back to flat tokens for more contrast and forced colours", () => {
    const flat = texture.slice(texture.indexOf("@media (prefers-contrast: more)"));
    expect(flat).toContain("(forced-colors: active)");
    expect(flat).toMatch(/\.plate \{\s*background: none;/);
    expect(flat).toContain("display: none");
    expect(flat).not.toContain("--grad-");
  });

  it("keeps texture off scanning surfaces", () => {
    expect(texture).not.toMatch(/table|pre\b|code|\.panel|\.cmds|\.field-figs|\.demo|\.editor/);
  });
});

describe("source privacy", () => {
  const sources = async (): Promise<[string, string][]> => {
    const files = [
      ...new Bun.Glob("**/*").scanSync({ cwd: new URL(".", import.meta.url).pathname }),
    ];
    const found = await Promise.all(
      files.map(
        async (f): Promise<[string, string]> => [
          `src/${f}`,
          await Bun.file(new URL(f, import.meta.url)).text(),
        ],
      ),
    );
    return [["index.html", page], ...found];
  };

  it("keeps private paths, addresses, hashes and handles out of the page and src/", async () => {
    for (const [name, text] of await sources()) {
      const own = text.split(REPO_URL).join("");
      const body = HASH_FIXTURES.has(name) ? own.replace(/\b[0-9a-f]{40}\b/gi, "") : own;
      expect([name, body.match(LEAK_PATTERNS)?.[0]]).toEqual([name, undefined]);
    }
  });

  it("keeps names from the optional out-of-repo denylist out of the page and src/", async () => {
    const names = (process.env.ENGRAM_PRIVATE_NAMES ?? "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    for (const [name, text] of await sources()) {
      for (const n of names)
        expect([name, text.toLowerCase().includes(n.toLowerCase())]).toEqual([name, false]);
    }
  });
});
