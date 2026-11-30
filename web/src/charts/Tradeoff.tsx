/** Tokens against time for the read-only suite, with the Pareto frontier. Lower left is better. */

import { type MouseEvent, useRef, useState } from "react";
import { useInView } from "../hooks/useInView.ts";
import { useWidth } from "../hooks/useWidth.ts";
import { ABLATION_EVOLUTION_POINTS, getDataset, type ParetoArm } from "../lib/benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";
import {
  HIT_RADIUS,
  labelOffset,
  type Placed,
  type PlotLayout,
  type PlotView,
  plotFrame,
  plotLayout,
  pointAt,
} from "./plot-model.ts";

const VIEWS: readonly { readonly id: PlotView; readonly label: string }[] = [
  { id: "qwen4", label: "Qwen 4 Max" },
  { id: "deepseek", label: "DeepSeek v4.1" },
  { id: "neon", label: "Neon Medium" },
  { id: "path", label: "v1.0 to v1.4" },
  { id: "v1.0-static", label: "Early baseline" },
];

const ARMS: readonly { readonly arm: ParetoArm; readonly label: string }[] = [
  { arm: "engram-v14", label: "Engram v1.4" },
  { arm: "engram-v13", label: "Engram v1.3" },
  { arm: "engram-v10", label: "Engram v1.0" },
  { arm: "handoff", label: "Written handoff" },
  { arm: "scratch", label: "From scratch" },
];

function Glyph({ arm }: { readonly arm: ParetoArm }) {
  if (arm === "scratch")
    return <path className="glyph" data-arm={arm} d="M0,-7.5L7.5,0L0,7.5L-7.5,0Z" />;
  return <circle className="glyph" data-arm={arm} r={arm === "engram-v14" ? 8 : 6.5} />;
}

const compact = (value: number) =>
  value >= 1000 ? `${Math.round(value / 100) / 10}k` : `${Math.round(value)}`;

function Mark({
  point,
  onShow,
}: {
  readonly point: Placed;
  readonly onShow: (id: string | null) => void;
}) {
  const offset = labelOffset(point.labelPos);
  return (
    <g className="mark-point" style={{ transform: `translate(${point.x}px, ${point.y}px)` }}>
      <Glyph arm={point.arm} />
      <text x={offset.dx} y={offset.dy} textAnchor={offset.end ? "end" : "start"}>
        {point.shortLabel}
      </text>
      {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: a focusable data point that reads as an image of its values */}
      <circle
        r={HIT_RADIUS}
        className="hit"
        tabIndex={0}
        role="img"
        aria-label={`${point.label}: ${formatNumber(point.tokens)} tokens, ${point.wallSeconds} seconds, ${point.passText}`}
        onFocus={(event) => {
          // A tap focuses the top circle, which may not be the point under the finger.
          if (event.currentTarget.matches(":focus-visible")) onShow(point.id);
        }}
        onBlur={() => onShow(null)}
      />
    </g>
  );
}

function Axes({ layout }: { readonly layout: PlotLayout }) {
  const { frame } = layout;
  return (
    <>
      {layout.yTicks.map((tick) => (
        <g key={tick.at}>
          <line
            className="grid"
            x1={frame.left}
            x2={frame.width - frame.right}
            y1={tick.at}
            y2={tick.at}
          />
          <text className="tick" x={frame.left - 8} y={tick.at + 4} textAnchor="end">
            {compact(tick.value)} s
          </text>
        </g>
      ))}
      {layout.xTicks.map((tick) => (
        <text
          key={tick.at}
          className="tick"
          x={tick.at}
          y={frame.height - frame.bottom + 18}
          textAnchor="middle"
        >
          {compact(tick.value)}
        </text>
      ))}
      <text
        className="axis-title"
        x={frame.width - frame.right}
        y={frame.height - 8}
        textAnchor="end"
      >
        Median prompt tokens
      </text>
    </>
  );
}

function aimed(event: MouseEvent<SVGSVGElement>, { frame, points }: PlotLayout) {
  const box = event.currentTarget.getBoundingClientRect();
  const x = ((event.clientX - box.left) / box.width) * frame.width;
  const y = ((event.clientY - box.top) / box.height) * frame.height;
  return pointAt(points, x, y)?.id ?? null;
}

function Plot({ view }: { readonly view: PlotView }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const layout = plotLayout(view, plotFrame(useWidth(ref, 760)));
  const { frame } = layout;
  const tip = layout.points.find((p) => p.id === shown);

  return (
    <div ref={ref} className="plot-area">
      <div className="plot-canvas" style={{ maxWidth: frame.width }}>
        {/* biome-ignore lint/a11y/useSemanticElements: an SVG cannot be a fieldset */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: each point has its own focus target */}
        <svg
          viewBox={`0 0 ${frame.width} ${frame.height}`}
          role="group"
          aria-label="Scatter of tokens and wall time"
          onPointerMove={(e) => e.pointerType !== "touch" && setShown(aimed(e, layout))}
          onPointerLeave={(e) => e.pointerType !== "touch" && setShown(null)}
          onClick={(e) => setShown(aimed(e, layout))}
        >
          <Axes layout={layout} />
          <path className="frontier" d={layout.frontier} />
          {layout.paths.map((path) => (
            <path key={path.id} className="path" d={path.d} pathLength={1}>
              <title>{path.label}</title>
            </path>
          ))}
          {layout.points.map((point) => (
            <Mark key={view === "path" ? point.id : point.arm} point={point} onShow={setShown} />
          ))}
        </svg>
        {tip ? (
          <div
            className="tooltip"
            style={{
              left: `${(tip.x / frame.width) * 100}%`,
              top: `${(tip.y / frame.height) * 100}%`,
            }}
          >
            <strong>{tip.label}</strong>
            <span className="num">{formatNumber(tip.tokens)} tokens</span>
            <span className="num">{tip.wallSeconds} s</span>
            <span>{tip.passText}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Legend({ view }: { readonly view: PlotView }) {
  const points = view === "path" ? ABLATION_EVOLUTION_POINTS : getDataset(view).paretoPoints;
  const arms = ARMS.filter((a) => points.some((p) => p.arm === a.arm));
  return (
    <ul className="plot-legend">
      {arms.map((item) => (
        <li key={item.arm}>
          <svg width="18" height="18" viewBox="-9 -9 18 18" aria-hidden="true">
            <Glyph arm={item.arm} />
          </svg>
          {item.label}
        </li>
      ))}
      <li>
        <span className="frontier-key" aria-hidden="true" />
        Nothing beats this on both
      </li>
    </ul>
  );
}

export function Tradeoff() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.3);
  const [view, setView] = useState<PlotView>("qwen4");
  const caption =
    view === "path"
      ? "Each line follows one model from v1.0 to v1.3 to v1.4. All three move toward less time and fewer tokens."
      : getDataset(view).paretoCaption;

  return (
    <div ref={ref} className="exhibit" data-seen={seen}>
      <div className="exhibit-head">
        <div>
          <h3>Tokens against time</h3>
          <p className="note">Read-only resume tasks. Lower and further left is better.</p>
        </div>
        <fieldset className="segmented">
          <legend className="sr-only">Result set</legend>
          {VIEWS.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={option.id === view}
              onClick={() => setView(option.id)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>
      <Legend view={view} />
      <figure className="chart plot" data-view={view}>
        <Plot view={view} />
        <figcaption className="note">{caption}</figcaption>
      </figure>
    </div>
  );
}
