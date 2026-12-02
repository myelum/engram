/** The numbers written into index.html must follow the data modules they come from. */

import { describe, expect, it } from "bun:test";
import type { MemoryKind } from "../server/types.ts";
import { INDEXING_ROWS } from "./lib/benchmark-data.ts";
import { REPO_URL } from "./lib/content.ts";
import { computeHeatAtDay, HEAT_FLOOR } from "./lib/heat-model.ts";
import { getReleaseSuite, type ReleaseArm, releaseResult } from "./lib/release-benchmark-data.ts";
import { ROWS16 } from "./lib/round16-data.ts";
import {
  type ArmId,
  type Cell,
  CURRENT,
  MODEL_RUNS,
  medianSaving,
  PLANNED16,
  passTotal,
  type SuiteId,
} from "./lib/rounds.ts";
import { SUITES } from "./results/data.ts";

const page = await Bun.file(new URL("../index.html", import.meta.url)).text();
const glance = await Bun.file(new URL("./results/glance.ts", import.meta.url)).text();
const compare = await Bun.file(new URL("./styles/compare.css", import.meta.url)).text();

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

/** One setup's medians for one model and task; throws when the data lacks it. */
function cellOf(model: string, suite: SuiteId, arm: ArmId): Cell {
  const cell = MODEL_RUNS.find((m) => m.key === model)?.suites[suite]?.[arm];
  if (!cell) throw new Error(`no ${arm} runs of ${suite} for ${model}`);
  return cell;
}

describe("what the headline medians hide", () => {
  it("names the model that read more and the setups that passed as much or more", () => {
    const reads = (model: string) =>
      cellOf(model, "resume", "engram").tokens / cellOf(model, "resume", "scratch").tokens;
    // The sentence names Hy4 as the one model that read more.
    expect(reads("hy4")).toBeGreaterThan(1.05);
    for (const { key } of CURRENT) if (key !== "hy4") expect(reads(key)).toBeLessThanOrEqual(1.05);
    expect(page).toContain(`Resuming, Hy4 read ${Math.round((reads("hy4") - 1) * 100)}% more`);
    const [resumed, runs] = passTotal("resume", "engram");
    expect(passTotal("resume", "scratch")[0]).toBe(resumed);
    expect(passTotal("resume", "previous")[0]).toBeGreaterThan(resumed);
    expect(passTotal("resume", "older")[0]).toBeGreaterThan(resumed);
    expect(page).toContain(
      `engram passed ${resumed} of ${runs} runs, as many as from scratch but fewer than 1.5.0 (${passTotal("resume", "previous")[0]}) and 1.4.0 (${passTotal("resume", "older")[0]}).`,
    );
    const [noted, fixes] = passTotal("coding", "handoff");
    expect(page).toContain(`A written handoff passed ${noted} of ${fixes} bug fixes.`);
  });

  it("says up front that a notes file beat engram at the hand-over", () => {
    const measured = CURRENT.filter((model) => model.suites.relay);
    expect(measured).toHaveLength(3);
    for (const { key } of measured) {
      const [engram, notes] = (["engram", "scratch"] as const).map(
        (arm) => cellOf(key, "relay", arm).tokens,
      );
      expect((engram ?? 0) / (notes ?? 1)).toBeGreaterThan(1.05);
    }
    const [passed, runs] = passTotal("relay", "engram");
    expect(passTotal("relay", "scratch")).toEqual([runs, runs]);
    expect(page).toContain(
      `Handing over, engram read more than a plain notes file with all three models measured there, and passed ${passed} of ${runs} runs; the notes file passed all ${runs}.`,
    );
  });

  it("shows only finished tasks and names the models it left out", () => {
    expect(page).not.toContain("still running");
    for (const model of CURRENT)
      for (const suite of SUITES) {
        const arms = model.suites[suite.id];
        if (!arms) {
          expect(suite.says).toContain(`${model.short} ran too few`);
          continue;
        }
        for (const cell of Object.values(arms)) expect(cell.runs).toBe(PLANNED16[suite.id]);
      }
  });

  it("keeps the unshown hand-over's engram timeout in the open", () => {
    const row = ROWS16.find(
      ([model, suite, arm]) => model === "hy4" && suite === "relay" && arm === "engram",
    );
    expect(row?.slice(4)).toEqual([360, 0, 1]);
    expect(page).toContain("Its one engram run there hit the time limit.");
  });

  it("keeps the earlier round's losses, as its data shows them", () => {
    const [older, newer] = (["previous", "engram"] as const).map((arm) =>
      cellOf("deepseek-15", "coding", arm),
    );
    expect(older?.tokens).toBeLessThan(newer?.tokens ?? 0);
    expect(older?.wallSeconds).toBeLessThan(newer?.wallSeconds ?? 0);
    expect(page).toContain(
      "1.4.0 read fewer tokens and finished sooner than 1.5.0 on DeepSeek bug fixes",
    );
    const find = (model: string, arm: ArmId) => cellOf(model, "discovery", arm).tokens;
    expect(find("deepseek-15", "engram")).toBeLessThan(find("deepseek-15", "scratch"));
    expect(find("qwen-15", "engram")).toBeGreaterThan(find("qwen-15", "scratch"));
    expect(page).toContain("engram read fewer tokens with DeepSeek, slightly more with Qwen");
  });

  it("states the largest number of runs in a cell", () => {
    const runs = MODEL_RUNS.flatMap((m) =>
      Object.values(m.suites).flatMap((arms) => Object.values(arms).map((cell) => cell.runs)),
    );
    expect(page).toContain(`at most ${Math.max(...runs)} runs per model, task and setup`);
  });
});

describe("the headline figures", () => {
  it("states the token savings against starting from scratch", () => {
    expect(medianSaving("resume")).toBeGreaterThan(0);
    expect(medianSaving("coding")).toBeGreaterThan(0);
    expect(page).toContain(`to resume a task</dt><dd>${medianSaving("resume")}%</dd>`);
    expect(page).toContain(`to fix a real bug</dt><dd>${medianSaving("coding")}%</dd>`);
  });

  it("states the pass counts, losses included", () => {
    const [fixed, fixRuns] = passTotal("coding", "engram");
    const [fresh, freshRuns] = passTotal("coding", "scratch");
    expect(page).toContain(
      `against ${fresh}/${freshRuns} from scratch</dt><dd>${fixed}/${fixRuns}</dd>`,
    );
  });

  it("states the number of models and the earlier round's bug fixes", () => {
    expect(new Set(MODEL_RUNS.map((model) => model.name)).size).toBe(5);
    expect(page).toContain("Five models in two rounds");
    const fixes = (arm: ReleaseArm) => releaseResult(getReleaseSuite("coding"), arm)?.passed;
    expect(page).toContain(
      `1.5.0 passed ${fixes("engram")} of 12 bug fixes; 1.4.0 passed ${fixes("previous")} and a fresh start ${fixes("scratch")}.`,
    );
  });

  it("shows what the medians hide beside them, with no click", () => {
    const hero = page.match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? "";
    const figures = hero.indexOf('<dl class="figures">');
    const hide = hero.indexOf("Resuming, Hy4 read");
    expect(figures).toBeGreaterThan(-1);
    expect(hide).toBeGreaterThan(figures);
    expect(hero.slice(figures, hide)).not.toContain("<details");
  });

  it("names the release whose brief the demo prints", () => {
    const [{ version } = { version: "" }] = CURRENT;
    expect(page).toMatch(new RegExp(`\\$ engram brief <span class="cmt"># ${version}</span>`));
  });

  it("states the indexing and brief times", () => {
    for (const { time } of INDEXING_ROWS) {
      const [value = "", unit = ""] = time.split(" ");
      expect(page).toContain(
        `<dd>${Number(value) >= 10 ? Math.round(Number(value)) : value}<small>${unit}</small></dd>`,
      );
    }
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

describe("the measurements switchers", () => {
  const results = page.match(/<section class="band" id="results">[\s\S]*?<\/section>/)?.[0] ?? "";

  it("are tablists whose tabs say which one is selected, with one in the tab order", () => {
    for (const group of ["suite", "model"]) {
      expect(results).toMatch(new RegExp(`role="tablist"[^>]*data-filter="${group}"`));
    }
    const tasks = results.match(/<button[^>]*role="tab"[^>]*data-value="[a-z]+"[^>]*>/g) ?? [];
    expect(tasks).toHaveLength(4);
    expect(tasks.filter((tab) => tab.includes('aria-selected="true"'))).toHaveLength(1);
    expect(tasks.filter((tab) => tab.includes('tabindex="0"'))).toHaveLength(1);
    expect(results).not.toContain("aria-pressed");
  });

  it("point every tab at the panel it controls", () => {
    const tasks = results.match(/<button[^>]*role="tab"[^>]*id="task-[a-z]+"[^>]*>/g) ?? [];
    expect(tasks).toHaveLength(4);
    for (const tab of tasks) expect(tab).toContain('aria-controls="task-panel"');
    expect(glance).toMatch(/role="tab" id="model-\$\{model\.key\}" aria-controls="model-panel"/);
  });

  it("keeps the setup swatch on the benchmark legend, not the trust shelf", () => {
    expect(compare).toContain(".legend li[data-arm]::before");
    expect(compare).not.toMatch(/\.legend li::before/);
  });

  it("morph only the model panel, so both rows of tabs stay clickable", async () => {
    const panel = await Bun.file(new URL("./results/panel.ts", import.meta.url)).text();
    const scopes = [...panel.matchAll(/morph\(([^,]+),/g)].map(([, scope]) => scope);
    expect(scopes).toHaveLength(2);
    for (const scope of scopes) expect(scope).toBe('byId("model-panel")');
  });

  it("name their tab panels, and show every model before the table", () => {
    expect(results).toContain('role="tabpanel" id="task-panel" aria-labelledby="task-resume"');
    expect(results).toContain('role="tabpanel" id="model-panel"');
    expect(results.indexOf('data-filter="model"')).toBeLessThan(results.indexOf("<details>"));
    expect(results).toContain('<table id="points">');
  });

  it("draw bars on one track, not squares to count", () => {
    expect(results).not.toMatch(/\b20 squares|Fewer squares|<canvas/);
    expect(results).toContain("The line marks the baseline, 100%");
  });
});

describe("the field telemetry band", () => {
  const field = page.match(/<section class="band" id="field">[\s\S]*?<\/section>/)?.[0] ?? "";
  const results = page.match(/<section class="band" id="results">[\s\S]*?<\/section>/)?.[0] ?? "";

  it("renders after the results, as its own section", () => {
    expect(field).not.toBe("");
    expect(page.indexOf('id="field"')).toBeGreaterThan(page.indexOf('id="results"'));
    expect(results).not.toContain('id="field"');
  });

  it("keeps the field numbers out of the controlled results", () => {
    for (const figure of ["1,316", "16 of 53", "342 "]) {
      expect(field).toContain(figure);
      expect(results).not.toContain(figure);
    }
    expect(field).not.toContain('id="points"');
    expect(field).not.toContain('id="charts"');
  });

  it("says plainly that it is no savings claim and names the claim gap", () => {
    expect(field).toContain("There was no run without engram");
    expect(field).toContain("It is no savings claim");
    expect(field).toContain("--release-claim");
  });

  it("shows the measured sprint scale as four figures", () => {
    const figs = field.match(/<dl class="field-figs field-kpis">[\s\S]*?<\/dl>/)?.[0] ?? "";
    for (const figure of ["2.70B", "0.023%", "40 / 0", "<dd>38</dd>"])
      expect(figs).toContain(figure);
    expect(figs.match(/<dd>/g)).toHaveLength(4);
    for (const detail of [
      "342 agent runs",
      "573K tokens",
      "210 engram-touched runs",
      "105 unrated",
    ])
      expect(figs).toContain(detail);
    expect(field).not.toContain("324");
  });

  it("labels the counterfactual a projection, never a measured control run", () => {
    const cf = field.match(/<div class="cf">[\s\S]*?<\/p>\s*<\/div>/)?.[0] ?? "";
    expect(cf).toContain("PROJECTION FROM CONTROLLED BENCHMARK (-37% TO -42%) · NOT A CONTROL RUN");
    expect(cf).toContain("Estimated cost without engram (projected, not measured)");
    expect(cf).toContain("measured ÷ (1 − s)");
    expect(cf).toContain("37% (fixing a bug) to 42% (resuming a task)");
    for (const range of ["+360M – +440M", "$160 – $200", "+1.46B – +1.80B", "$690 – $850"])
      expect(cf).toContain(range);
    expect(cf).not.toMatch(/\bsaved\b|\bwe saved\b|actually cost/i);
  });

  it("keeps the projected bars on one scale and each bar named for screen readers", () => {
    const tracks = field.match(/<div class="cf-track"[^>]*>/g) ?? [];
    expect(tracks).toHaveLength(4);
    for (const track of tracks)
      expect(track).toMatch(/role="img" aria-label="[^"]+scale 0 to 4\.3 billion"/);
    const widths = [...field.matchAll(/--from:([\d.]+)%;--len:([\d.]+)%/g)].map(
      ([, from, len]) => Number(from) + Number(len),
    );
    expect(Math.max(...widths)).toBeLessThanOrEqual(100);
  });

  it("draws every bar and tick in exact proportion to the 4.3B scale", () => {
    const pct = (millions: number) => (millions / 4300) * 100;
    type Seg = { from: number; len: number };
    const tracks: Seg[][] = [...field.matchAll(/<div class="cf-track"[^>]*>(.*?)<\/div>/g)].map(
      (track) =>
        [...(track[1] ?? "").matchAll(/--from:([\d.]+)%;--len:([\d.]+)%/g)].map((seg) => ({
          from: Number(seg[1]),
          len: Number(seg[2]),
        })),
    );
    const cases = [
      { measured: 610, low: 610 / 0.63, high: 610 / 0.58 },
      { measured: 2480, low: 2480 / 0.63, high: 2480 / 0.58 },
    ];
    cases.forEach(({ measured, low, high }, i) => {
      const [m] = tracks[i * 2] ?? [];
      const [, x, r] = tracks[i * 2 + 1] ?? [];
      expect(tracks[i * 2]).toHaveLength(1);
      expect(m?.from).toBe(0);
      expect(m?.len).toBeCloseTo(pct(measured), 1);
      expect(x?.from).toBeCloseTo(pct(measured), 1);
      expect((x?.from ?? 0) + (x?.len ?? 0)).toBeCloseTo(pct(low), 1);
      expect(r?.from).toBeCloseTo(pct(low), 1);
      expect((r?.from ?? 0) + (r?.len ?? 0)).toBeCloseTo(pct(high), 1);
    });
    const ticks = [...field.matchAll(/left:([\d.]+)%">(\d)B/g)];
    expect(ticks).toHaveLength(4);
    for (const tick of ticks) expect(Number(tick[1])).toBeCloseTo(pct(Number(tick[2]) * 1000), 1);
  });

  it("repeats the measured overhead and the projection's limits", () => {
    expect(field).toContain("0.023%");
    expect(field).toContain("no parallel un-instrumented control run");
    expect(field).toContain("a projection from the controlled 1.6.0 medians, not a subtraction");
    expect(field).toContain("Hy4, read 60% more tokens");
    expect(field).toContain("short one-shot subagents");
  });

  it("is not counted up on view, so its thousands separator survives", () => {
    expect(field).not.toContain('class="speed"');
    expect(field).not.toContain('class="figures"');
  });

  it("leaks no private path, address, hash or handle", () => {
    expect(field).not.toMatch(LEAK_PATTERNS);
    expect(field).not.toMatch(/\b[0-9a-f]{7,40}\b/i);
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
