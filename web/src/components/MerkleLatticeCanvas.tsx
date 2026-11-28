/**
 * Thin React host mounting the Three.js 3D Merkle-DAG & Neural Heat-Decay Lattice.
 */

import { useEffect, useRef } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion.ts";
import { mountMerkleLattice } from "../lib/merkle-scene.ts";

export function MerkleLatticeCanvas({
  ready,
  doing,
  blocked,
  done,
}: {
  ready: number;
  doing: number;
  blocked: number;
  done: number;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    return mountMerkleLattice(container, reducedMotion, [ready, doing, blocked, done]);
  }, [reducedMotion, ready, doing, blocked, done]);

  return <div ref={hostRef} className="hero__canvas-layer" aria-hidden="true" />;
}
