/** Heat over 120 days for the five memory kinds, with a cursor at the chosen day. */

import type { MemoryKind } from "../../server/types.ts";
import {
  computeHeatAtDayFloat,
  HEAT_FLOOR,
  heatCssColor,
  MEMORY_KINDS,
  type SampleMemory,
} from "../lib/heat-model.ts";

export const HEAT_DAYS = 120;
const W = 420;
const H = 188;
const PAD = { left: 30, right: 8, top: 10, bottom: 22 };

const LABELS: Readonly<Record<MemoryKind, { readonly day: number; readonly dy: number }>> = {
  invariant: { day: 84, dy: -8 },
  decision: { day: 58, dy: -8 },
  finding: { day: 33, dy: -8 },
  blocker: { day: 9, dy: -2 },
  file: { day: 5, dy: 6 },
};

const x = (day: number) => PAD.left + (day / HEAT_DAYS) * (W - PAD.left - PAD.right);
const y = (heat: number) => PAD.top + (1 - heat / 1000) * (H - PAD.top - PAD.bottom);

const fresh = (kind: MemoryKind): SampleMemory => ({
  id: kind,
  kind,
  initialAgeDays: 0,
  pinned: false,
  tokens: 0,
  text: "",
  evidence: "",
});

const KINDS = Object.keys(MEMORY_KINDS) as MemoryKind[];

const PATHS = KINDS.map((kind) => {
  const points = Array.from({ length: 241 }, (_, i) => {
    const day = (i / 240) * HEAT_DAYS;
    return `${x(day).toFixed(1)},${y(computeHeatAtDayFloat(fresh(kind), day)).toFixed(1)}`;
  });
  return { kind, d: `M${points.join("L")}` };
});

export function HalfLife({ day }: { readonly day: number }) {
  return (
    <figure className="chart halflife">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Heat over ${HEAT_DAYS} days by memory kind, cursor at day ${day}`}
      >
        {[0, 500, 1000].map((tick) => (
          <g key={tick}>
            <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="tick" x={PAD.left - 6} y={y(tick) + 3.5} textAnchor="end">
              {tick}
            </text>
          </g>
        ))}
        {[0, 30, 60, 90, 120].map((tick) => (
          <text
            key={tick}
            className="tick"
            x={x(tick)}
            y={H - 5}
            textAnchor={tick === 0 ? "start" : tick === 120 ? "end" : "middle"}
          >
            {tick === 120 ? "120 days" : tick}
          </text>
        ))}
        <line
          className="floor"
          x1={PAD.left}
          x2={W - PAD.right}
          y1={y(HEAT_FLOOR)}
          y2={y(HEAT_FLOOR)}
        />
        {PATHS.map(({ kind, d }) => {
          const label = LABELS[kind];
          return (
            <g key={kind}>
              <path className="curve" d={d} />
              <text
                className="series-label"
                x={x(label.day)}
                y={y(computeHeatAtDayFloat(fresh(kind), label.day)) + label.dy}
              >
                {MEMORY_KINDS[kind].label.toLowerCase()}, {MEMORY_KINDS[kind].halfLifeDays} d
              </text>
            </g>
          );
        })}
        <line className="cursor" x1={x(day)} x2={x(day)} y1={PAD.top} y2={H - PAD.bottom} />
        {KINDS.map((kind) => {
          const heat = computeHeatAtDayFloat(fresh(kind), day);
          return (
            <circle
              key={kind}
              className="point"
              cx={x(day)}
              cy={y(heat)}
              r="4"
              style={{ fill: heatCssColor(heat) }}
            />
          );
        })}
      </svg>
      <figcaption className="note">
        Half-life of each kind. Below the dashed line, heat 32, a memory leaves boot.
      </figcaption>
    </figure>
  );
}
