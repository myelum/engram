/**
 * Full-bleed persistent fixed WebGL canvas mounting the Three.js Engram Cortex engine.
 * Degrades cleanly to a subtle CSS radial atmospheric ground when WebGL is unavailable.
 */

import { type RefObject, useEffect, useRef, useState } from "react";
import { type MountedCortex, mountCortexEngine, type SceneDirector } from "../lib/cortex-engine.ts";

type EngramCortexCanvasProps = {
  readonly directorRef: RefObject<SceneDirector>;
  readonly reducedMotion: boolean;
  readonly staticRenderTick: number;
};

/** Renders the fixed Three.js WebGL particle cortex behind all four showcase acts. */
export function EngramCortexCanvas({
  directorRef,
  reducedMotion,
  staticRenderTick,
}: EngramCortexCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<MountedCortex | null>(null);
  const [webglReady, setWebglReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const mounted = mountCortexEngine(canvas, directorRef.current, reducedMotion);
    engineRef.current = mounted;
    setWebglReady(mounted !== null);

    return () => {
      mounted?.dispose();
      engineRef.current = null;
    };
  }, [directorRef, reducedMotion]);

  useEffect(() => {
    if (reducedMotion && staticRenderTick > 0) {
      engineRef.current?.renderStaticNow();
    }
  }, [reducedMotion, staticRenderTick]);

  return (
    <div className={`cortex-stage ${webglReady ? "cortex-stage--webgl" : ""}`} aria-hidden="true">
      <div className="cortex-atmosphere" />
      <canvas ref={canvasRef} className="cortex-canvas" />
      <div className="cortex-vignette" />
    </div>
  );
}
