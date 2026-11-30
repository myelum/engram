/** The Pareto scatter itself: SVG marks, one keyboard button per point, and the tooltip. */

import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useWidth } from "../hooks/useWidth.ts";
import { formatNumber } from "../lib/format.ts";
import {
  RELEASE_ARM_NAMES,
  RELEASE_MODEL_NAMES,
  type ReleaseArm,
  type ReleaseModelId,
  type ReleaseSuiteId,
  releaseModelResults,
} from "../lib/release-benchmark-data.ts";
import {
  type Box,
  type Placed,
  type PlotLayout,
  plotFrame,
  plotLayout,
  pointAt,
  SHORT_MODEL_NAMES,
  tooltipAfterPointer,
} from "./plot-model.ts";

/** Shape names the model, fill names the arm. */
export function Glyph({
  model,
  arm,
}: {
  readonly model: ReleaseModelId;
  readonly arm?: ReleaseArm;
}) {
  return model === "qwen" ? (
    <rect className="glyph" data-arm={arm} x={-6} y={-6} width={12} height={12} rx={1.5} />
  ) : (
    <circle className="glyph" data-arm={arm} r={7} />
  );
}

const compact = (value: number) => (value >= 1000 ? `${value / 1000}k` : `${value}`);

const passText = (p: Placed) => `${p.passed} of ${p.runs} runs passed`;

const describe = (p: Placed) =>
  `${RELEASE_ARM_NAMES[p.arm]}, ${RELEASE_MODEL_NAMES[p.model]}: ${formatNumber(p.tokens)} prompt tokens, ${p.wallSeconds.toFixed(1)} seconds, ${passText(p)}${p.onFrontier ? `, on the ${SHORT_MODEL_NAMES[p.model]} frontier` : ""}`;

function QuadrantName({ box, narrow }: { readonly box: Box; readonly narrow: boolean }) {
  const x = box.x + (narrow ? 6 : 8);
  return narrow ? (
    <text className="quadrant-name" x={x} y={box.y + 14}>
      At or below
      <tspan x={x} dy={15}>
        median on both
      </tspan>
    </text>
  ) : (
    <text className="quadrant-name" x={x} y={box.y + 14}>
      At or below median on both
    </text>
  );
}

function Axes({ layout }: { readonly layout: PlotLayout }) {
  const { frame, xTicks, yTicks, quadrant, caption } = layout;
  const bottom = frame.height - frame.bottom;
  return (
    <>
      <rect className="quadrant" {...quadrant} />
      <QuadrantName box={caption} narrow={frame.width < 560} />
      {yTicks.map((tick) => (
        <g key={tick.value}>
          <line
            className="grid"
            x1={frame.left}
            x2={frame.width - frame.right}
            y1={tick.at}
            y2={tick.at}
          />
          <text className="tick" x={frame.left - 8} y={tick.at + 4} textAnchor="end">
            {tick.value} s
          </text>
        </g>
      ))}
      {xTicks.map((tick) => (
        <g key={tick.value}>
          <line className="grid" x1={tick.at} x2={tick.at} y1={frame.top} y2={bottom} />
          <text className="tick" x={tick.at} y={bottom + 18} textAnchor="middle">
            {compact(tick.value)}
          </text>
        </g>
      ))}
      <text
        className="axis-title"
        x={frame.width - frame.right}
        y={frame.height - 8}
        textAnchor="end"
      >
        Median prompt tokens, log scale
      </text>
    </>
  );
}

function Mark({ point, active }: { readonly point: Placed; readonly active: boolean }) {
  const { label, x, y } = point;
  return (
    <g
      className="mark-point"
      data-active={active}
      style={{ transform: `translate(${x}px, ${y}px)` }}
    >
      {point.leader ? (
        <line
          className="leader"
          x2={Math.min(Math.max(x, label.x), label.x + label.width) - x}
          y2={Math.min(Math.max(y, label.y), label.y + label.height) - y}
        />
      ) : null}
      {point.passed < point.runs ? <circle className="failed" r={11} /> : null}
      <Glyph model={point.model} arm={point.arm} />
      <text data-arm={point.arm} x={label.x - x} y={label.y - y + 11.5}>
        {point.text}
      </text>
    </g>
  );
}

function Tooltip({
  point,
  frame,
}: {
  readonly point: Placed;
  readonly frame: PlotLayout["frame"];
}) {
  const share = point.x / frame.width;
  const side = share < 0.3 ? "start" : share > 0.7 ? "end" : "middle";
  const clean = point.passed === point.runs;
  return (
    <div
      className="tooltip"
      data-side={side}
      data-below={point.y < 150}
      style={{ left: `${share * 100}%`, top: `${(point.y / frame.height) * 100}%` }}
    >
      <strong>{RELEASE_ARM_NAMES[point.arm]}</strong>
      <span>{RELEASE_MODEL_NAMES[point.model]}</span>
      <span className="num">{formatNumber(point.tokens)} prompt tokens</span>
      <span className="num">{point.wallSeconds.toFixed(1)} s median wall time</span>
      <span className="num">
        <span className={clean ? "ok" : "fail"}>{clean ? "✓" : "✕"}</span> {passText(point)}
      </span>
      {point.onFrontier ? <span>On the {SHORT_MODEL_NAMES[point.model]} frontier</span> : null}
    </div>
  );
}

/** Closes the tooltip on Escape or a press outside the plot. */
function useDismiss(open: boolean, plot: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const key = (event: globalThis.KeyboardEvent) => event.key === "Escape" && close();
    const press = (event: PointerEvent) => !plot.current?.contains(event.target as Node) && close();
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", press);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", press);
    };
  }, [open, plot, close]);
}

const STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

type ButtonsProps = {
  readonly layout: PlotLayout;
  readonly onShow: (id: string | null) => void;
};

/**
 * One real button per point, for keyboard and screen readers; pointers go through to the SVG,
 * which picks the nearest point. One Tab stop: arrows walk from fewest to most tokens.
 */
function PointButtons({ layout: { frame, points }, onShow }: ButtonsProps) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [cursor, setCursor] = useState<string | null>(null);
  const order = [...points].sort((a, b) => a.tokens - b.tokens);
  const stop = order.find((p) => p.id === cursor)?.id ?? order[0]?.id;

  const walk = (event: KeyboardEvent, id: string) => {
    const here = order.findIndex((p) => p.id === id);
    const ends: Readonly<Record<string, number>> = { Home: 0, End: order.length - 1 };
    const step = STEPS[event.key];
    const to = ends[event.key] ?? (step ? here + step : undefined);
    if (to === undefined) return;
    event.preventDefault();
    const next = order[to];
    if (next) buttons.current.get(next.id)?.focus();
  };

  return order.map((point) => (
    <button
      key={point.id}
      ref={(node) => {
        if (node) buttons.current.set(point.id, node);
        else buttons.current.delete(point.id);
      }}
      type="button"
      className="point"
      data-id={point.id}
      style={{
        left: `${(point.x / frame.width) * 100}%`,
        top: `${(point.y / frame.height) * 100}%`,
      }}
      tabIndex={point.id === stop ? 0 : -1}
      aria-label={describe(point)}
      onKeyDown={(e) => walk(e, point.id)}
      onClick={() => onShow(point.id)}
      onFocus={() => {
        setCursor(point.id);
        onShow(point.id);
      }}
      onBlur={() => onShow(null)}
    />
  ));
}

export function ParetoPlot({ suite }: { readonly suite: ReleaseSuiteId }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const layout = plotLayout(releaseModelResults(suite), plotFrame(useWidth(ref, 760)));
  const { frame, points } = layout;
  const tip = points.find((p) => p.id === shown);
  useDismiss(shown !== null, ref, () => setShown(null));

  // The pointer (moved, or scrolled away from) must not hide the focused point's values.
  const follow = (hit?: string) => {
    const focused = ref.current?.querySelector<HTMLElement>(".point:focus")?.dataset.id;
    setShown(tooltipAfterPointer(hit, focused, shown));
  };

  const aim = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * frame.width;
    const y = ((event.clientY - box.top) / box.height) * frame.height;
    follow(pointAt(points, x, y)?.id);
  };

  return (
    <div ref={ref}>
      <fieldset className="plot-canvas" style={{ maxWidth: frame.width }}>
        <legend className="sr-only">
          Points by prompt tokens and wall time. Arrow keys move between them.
        </legend>
        <svg
          viewBox={`0 0 ${frame.width} ${frame.height}`}
          aria-hidden="true"
          onPointerMove={(e) => e.pointerType !== "touch" && aim(e)}
          onPointerLeave={(e) => e.pointerType !== "touch" && follow()}
          onClick={aim}
        >
          <Axes layout={layout} />
          {layout.frontiers.map(({ model, path }) => (
            <path key={model} className="frontier" data-model={model} d={path} />
          ))}
          {points.map((point) => (
            <Mark key={point.id} point={point} active={point.id === shown} />
          ))}
        </svg>
        <PointButtons layout={layout} onShow={setShown} />
        {tip ? <Tooltip point={tip} frame={frame} /> : null}
      </fieldset>
    </div>
  );
}
