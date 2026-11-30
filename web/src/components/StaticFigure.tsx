/** The figure as plain SVG, for when the particle stage cannot draw it. */

import { useMemo } from "react";
import {
  type Figure,
  figureFromSeed,
  layerPoint,
  type Point3,
  segmentsFor,
} from "../lib/guilloche.ts";
import { useStageOff } from "../stage/availability.ts";

/** A seed to engrave, or a figure already drawn up, as the releases are. */
type Props =
  | { readonly seed: string; readonly figure?: never }
  | { readonly figure: Figure; readonly seed?: never };

function Drawing({ seed, figure }: Props) {
  const paths = useMemo(
    () =>
      (figure ?? figureFromSeed(seed)).layers.flatMap((layer, index) => {
        const segments = segmentsFor(layer);
        const point: Point3 = [0, 0, 0];
        return Array.from({ length: layer.strands }, (_, strand) => {
          const d = Array.from({ length: segments }, (_, k) => {
            layerPoint(layer, strand, (k / segments) * Math.PI * 2, point);
            return `${(point[0] * 100).toFixed(1)},${(-point[1] * 100).toFixed(1)}`;
          }).join(" ");
          return { key: `${index}-${strand}`, d: `M${d}Z`, heat: Math.round(layer.heat * 5) };
        });
      }),
    [seed, figure],
  );

  return (
    <svg className="static-figure" viewBox="-104 -104 208 208" aria-hidden="true">
      {paths.map((path) => (
        <path key={path.key} d={path.d} style={{ stroke: `var(--heat-${path.heat})` }} />
      ))}
    </svg>
  );
}

/** `always` draws it even with the stage running, for places the stage cannot reach. */
export function StaticFigure({ always = false, ...props }: Props & { readonly always?: boolean }) {
  const off = useStageOff();
  return off || always ? <Drawing {...props} /> : null;
}
