/** What the next session reads: one packet, drawn as the 4,096-token square. */

import { useEffect, useState } from "react";
import { Heading } from "../components/Heading.tsx";
import { HARNESSES, PACKETS, type PacketMode } from "../lib/content.ts";
import { formatNumber } from "../lib/format.ts";
import { heatCssColor } from "../lib/heat-model.ts";
import { TILE_TOKENS, usedTokens } from "../lib/tiles.ts";
import { stageStore } from "../stage/store.ts";

/** Parts without a heat (the envelope) draw in ink. */
const partColor = (heat: number): string =>
  heat < 0 ? "var(--ink-3d)" : heatCssColor(heat * 1000);

export function Handoff() {
  const [mode, setMode] = useState<PacketMode>("boot");
  const spec = PACKETS.find((packet) => packet.id === mode) ?? PACKETS[0];

  useEffect(() => {
    if (spec) stageStore.set({ packet: spec.parts });
  }, [spec]);

  if (!spec) return null;
  const used = usedTokens(spec.parts);

  return (
    <section
      id="handoff"
      data-scene="handoff"
      className="scene screen"
      aria-labelledby="handoff-title"
    >
      <div className="copy">
        <Heading id="handoff-title" text="The next session reads one packet." />
        <fieldset className="segmented">
          <legend className="sr-only">Packet command</legend>
          {PACKETS.map((packet) => (
            <button
              key={packet.id}
              type="button"
              aria-pressed={packet.id === mode}
              onClick={() => setMode(packet.id)}
            >
              {packet.id}
            </button>
          ))}
        </fieldset>
        <pre className="command-name">{spec.command}</pre>
        <p className="lead">{spec.summary}</p>
        <div className="still-packet" aria-hidden="true">
          {spec.parts.map((item) => (
            <span
              key={item.id}
              style={{
                width: `${(item.tokens / TILE_TOKENS) * 100}%`,
                background: partColor(item.heat),
              }}
            />
          ))}
        </div>
        <ul className="legend" aria-label="Parts of the packet">
          {spec.parts.map((item) => (
            <li key={item.id}>
              <span className="swatch" style={{ background: partColor(item.heat) }} />
              <span>{item.label}</span>
              <span className="num">{formatNumber(item.tokens)}</span>
            </li>
          ))}
        </ul>
        <p className="note">
          {formatNumber(used)} of {formatNumber(TILE_TOKENS)} tokens in this example. Each dot is a
          token. Part sizes are illustrative; the budget is the real default.
        </p>
        <p className="harnesses">
          The same JSON over CLI or stdio MCP for {HARNESSES.slice(0, -1).join(", ")} and{" "}
          {HARNESSES[HARNESSES.length - 1]}.
        </p>
      </div>
    </section>
  );
}
