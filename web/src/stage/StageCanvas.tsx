/** Mounts the stage behind the page. Three.js loads after the first paint; text never waits. */

import { useEffect, useRef, useState } from "react";
import { markStageOff } from "./availability.ts";
import type { Stage } from "./stage.ts";

type Props = {
  readonly theme: string;
  readonly reducedMotion: boolean;
};

export function StageCanvas({ theme, reducedMotion }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let disposed = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    import("./stage.ts")
      .then(({ createStage }) => {
        if (disposed) return;
        stageRef.current = createStage(canvas);
        setReady(true);
      })
      .catch((error: unknown) => {
        console.warn("3D stage unavailable", error);
        markStageOff();
      });
    return () => {
      disposed = true;
      stageRef.current?.dispose();
      stageRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (ready) stageRef.current?.setReducedMotion(reducedMotion);
  }, [ready, reducedMotion]);

  useEffect(() => {
    // Wait a frame so the new theme's tokens are applied before the stage reads them.
    const id = requestAnimationFrame(() => stageRef.current?.refreshTheme());
    return () => cancelAnimationFrame(id);
  }, [theme, ready]);

  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: the canvas is decoration and never focusable
  return <canvas ref={canvasRef} className="stage" aria-hidden="true" />;
}
