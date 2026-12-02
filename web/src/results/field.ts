/** In the field: briefing coverage per harness and how claims ended, from the snapshot. */

import { FIELD } from "./bench.generated.ts";
import { el } from "./draw.ts";
import type { Coverage } from "./types.ts";

const NAMES: Readonly<Record<Coverage["key"], string>> = {
  antigravity: "Antigravity conversations",
  "claude-main": "Claude Code main sessions",
  "claude-subagent": "Claude Code subagents",
};

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const stamp = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

/** One bar a harness: the share of sessions briefed, with its count and start date. */
export function buildCoverage(list: HTMLElement): void {
  list.replaceChildren(
    ...FIELD.coverage.map((c, i) => {
      const share = Math.round((c.briefed / c.sessions) * 100);
      const item = el("li", "fd-row");
      item.style.setProperty("--i", String(i));
      const name = el("span", "fd-name", NAMES[c.key]);
      name.append(el("small", "", `since ${day.format(new Date(c.since))}`));
      const track = el("span", "fd-track");
      track.setAttribute("aria-hidden", "true");
      const fill = el("i", "");
      fill.style.setProperty("--w", `${share}%`);
      track.append(fill);
      const value = el("span", "fd-val", `${share}%`);
      value.append(
        el(
          "small",
          "",
          `${c.briefed.toLocaleString("en-US")} of ${c.sessions.toLocaleString("en-US")}`,
        ),
      );
      item.append(name, track, value);
      return item;
    }),
  );
}

/** The claims as one tall bar split by outcome; a part at zero draws nothing but keeps its key. */
export function buildLeases(bar: HTMLElement, key: HTMLElement): void {
  const { claimed, revoked, expired, released } = FIELD.leases;
  const parts = [
    ["revoked", "Revoked", revoked],
    ["expired", "Expired", expired],
    ["released", "Released", released],
  ] as const;
  bar.setAttribute(
    "aria-label",
    `${claimed} claims: ${revoked} revoked, ${expired} expired, ${released} released`,
  );
  bar.replaceChildren(
    ...parts
      .filter(([, , n]) => n > 0)
      .map(([id, , n]) => {
        const part = el("span", "fd-part", String(n));
        part.dataset.k = id;
        part.style.flexGrow = String(n);
        return part;
      }),
  );
  key.replaceChildren(
    ...parts.map(([id, name, n]) => {
      const item = el("li", "", `${name} `);
      item.dataset.k = id;
      item.append(el("b", "", String(n)));
      return item;
    }),
  );
}

/** The snapshot's date line. */
export function snapshotLine(): string {
  const { from, to } = FIELD.leases;
  return `Snapshot ${stamp.format(new Date(FIELD.snapshotAt))} UTC. Claims from ${day.format(new Date(from))} to ${day.format(new Date(to))}.`;
}

/** The total number of claims, for the bar's heading. */
export const claimed = (): number => FIELD.leases.claimed;
