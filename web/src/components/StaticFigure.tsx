/** The figure as plain SVG, for when the particle stage cannot draw it. */

import { useMemo } from "react";
import { figureFromSeed, layerPoint, type Point3, segmentsFor } from "../lib/guilloche.ts";
import { useStageOff } from "../stage/availability.ts";

type Props = {
  readonly seed: string;
  /** Draws only the innermost bands, as the earlier releases do. */
  readonly layers?: number;
};

function Drawing({ seed, layers }: Props) {
  const paths = useMemo(
    () =>
      figureFromSeed(seed)
        .layers.slice(0, layers)
        .flatMap((layer, index) => {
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
    [seed, layers],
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
