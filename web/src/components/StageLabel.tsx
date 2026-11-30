/** A text label pinned to a point in the 3D scene. The stage moves it every frame. */

import { type ReactNode, useEffect, useRef } from "react";
import { anchors, type SceneId } from "../stage/store.ts";

type Props = {
  readonly scene: SceneId;
  readonly point: readonly [number, number, number];
  readonly children: ReactNode;
};

export function StageLabel({ scene, point, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [x, y, z] = point;

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const anchor = { element, scene, point: [x, y, z] as const };
    anchors.add(anchor);
    return () => {
      anchors.delete(anchor);
    };
  }, [scene, x, y, z]);

  return (
    <div ref={ref} className="stage-label" aria-hidden="true">
      <span>{children}</span>
    </div>
  );
}
