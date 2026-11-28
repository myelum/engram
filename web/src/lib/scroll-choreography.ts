/**
 * Pure zero-layout-thrash scroll choreography mapping cached section offsets + `window.scrollY`
 * into 100% continuous 3D camera kinematics and GPU shape morph parameters across Acts I–IV.
 */

import { EVO_SHAPE_KEYS, type ShapeKey } from "./cortex-shapes.ts";

export type SectionSpan = {
  readonly top: number;
  readonly height: number;
};

export type PageScrollBounds = {
  readonly viewportHeight: number;
  readonly hero: SectionSpan;
  readonly evolution: SectionSpan;
  readonly inside: SectionSpan;
  readonly cooling: SectionSpan;
  readonly wire: SectionSpan;
};

export type ScrollChoreography = {
  readonly fromShape: ShapeKey;
  readonly toShape: ShapeKey;
  readonly morph: number; // 0..1 linear progress (smoothed in GLSL)
  readonly evolutionPhase: number; // 0..4 continuous
  readonly evolutionProgress: number; // 0..1 continuous
  readonly evolutionStageIndex: number; // 0..4 rounded integer
  readonly cameraY: number;
  readonly cameraZ: number;
  readonly coolWeight: number; // 0..1 thermal cooling strength
};

const MAX_EVO_STAGE = EVO_SHAPE_KEYS.length - 1;

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Walks `offsetParent` once on mount/resize (never inside scroll listeners) for layout-free Y. */
export function measureOffsetTop(el: HTMLElement): number {
  let top = 0;
  let current: HTMLElement | null = el;
  while (current) {
    top += current.offsetTop;
    const parent: Element | null = current.offsetParent;
    current = parent instanceof HTMLElement ? parent : null;
  }
  return top;
}

/** Measures all 5 showcase section bounds once on mount/resize without calling `getBoundingClientRect`. */
export function measurePageBounds(): PageScrollBounds | null {
  const heroEl = document.getElementById("orbital-approach");
  const evoEl = document.getElementById("evolution");
  const insideEl = document.getElementById("inside");
  const coolingEl = document.getElementById("cooling");
  const wireEl = document.getElementById("wire");
  if (!heroEl || !evoEl || !insideEl || !coolingEl || !wireEl) return null;

  const span = (el: HTMLElement): SectionSpan => ({
    top: measureOffsetTop(el),
    height: Math.max(1, el.offsetHeight),
  });

  return {
    viewportHeight: Math.max(1, window.innerHeight),
    hero: span(heroEl),
    evolution: span(evoEl),
    inside: span(insideEl),
    cooling: span(coolingEl),
    wire: span(wireEl),
  };
}

/** Computes the exact scrollY destination for clicking an Act II stage pill (`0..4`). */
export function stageIndexToScrollY(
  index: number,
  bounds: PageScrollBounds,
  isEvoPinned: boolean,
): number {
  const clamped = clamp(index, 0, MAX_EVO_STAGE);
  const travel = isEvoPinned
    ? Math.max(1, bounds.evolution.height - bounds.viewportHeight)
    : Math.max(1, bounds.evolution.height * 0.65);
  return bounds.evolution.top + (clamped / MAX_EVO_STAGE) * travel;
}

/**
 * Evaluates continuous camera & GPU shape morph state strictly from `scrollY` and cached bounds.
 * Guarantees C0 continuity across every act boundary with zero discrete jumps.
 */
export function evaluateScrollChoreography(
  scrollY: number,
  bounds: PageScrollBounds,
  isEvoPinned: boolean,
  coolingDay: number,
  manualEvoStage: number | null,
): ScrollChoreography {
  const vh = Math.max(1, bounds.viewportHeight);
  const yHeroStart = bounds.hero.top;
  const yEvoStart = bounds.evolution.top;
  const evoTravel = isEvoPinned
    ? Math.max(1, bounds.evolution.height - vh)
    : Math.max(1, bounds.evolution.height * 0.65);
  const yEvoEnd = yEvoStart + evoTravel;
  const yInsideAnchor = Math.max(yEvoEnd + 1, bounds.inside.top - vh * 0.3);
  const yCoolingAnchor = Math.max(yInsideAnchor + 1, bounds.cooling.top - vh * 0.34);
  const yWireAnchor = Math.max(yCoolingAnchor + 1, bounds.wire.top - vh * 0.34);
  const yWireEnd = yWireAnchor + vh * 0.85;
  const coolNorm = clamp(coolingDay / 60, 0, 1);

  const evoProgressRaw = clamp((scrollY - yEvoStart) / Math.max(1, evoTravel), 0, 1);
  const effectiveEvoProgress =
    !isEvoPinned && manualEvoStage !== null
      ? clamp(manualEvoStage, 0, MAX_EVO_STAGE) / MAX_EVO_STAGE
      : evoProgressRaw;
  const effectiveEvoPhase = effectiveEvoProgress * MAX_EVO_STAGE;
  const effectiveEvoIdx = Math.round(effectiveEvoPhase);

  // Act I -> Act II Stage 00 smooth zoom dive & cross-morph
  if (scrollY <= yEvoStart) {
    const t = clamp((scrollY - yHeroStart) / Math.max(1, yEvoStart - yHeroStart), 0, 1);
    const s = smoothstep(t);
    const diveArc = Math.sin(t * Math.PI) * 76;
    const morph = clamp((t - 0.45) / 0.55, 0, 1);
    return {
      fromShape: "hero",
      toShape: "evo0",
      morph,
      evolutionPhase: 0,
      evolutionProgress: 0,
      evolutionStageIndex: 0,
      cameraY: lerp(8, 0, s),
      cameraZ: lerp(385, 365, s) - diveArc,
      coolWeight: 0,
    };
  }

  // Act II: Pinned continuous 00 -> 04 morph
  if (scrollY <= yEvoEnd) {
    const phase = effectiveEvoPhase;
    const lower = Math.min(MAX_EVO_STAGE - 1, Math.floor(phase));
    const upper = lower + 1;
    const fromShape = EVO_SHAPE_KEYS[lower] ?? "evo0";
    const toShape = EVO_SHAPE_KEYS[upper] ?? "evo4";
    const morph = clamp(phase - lower, 0, 1);
    return {
      fromShape,
      toShape,
      morph,
      evolutionPhase: phase,
      evolutionProgress: effectiveEvoProgress,
      evolutionStageIndex: effectiveEvoIdx,
      cameraY: lerp(0, -6, effectiveEvoProgress),
      cameraZ: 365 - Math.sin(effectiveEvoProgress * Math.PI) * 20,
      coolWeight: 0,
    };
  }

  // Leaving Act II -> diving inward into Act III Inside the Engram
  if (scrollY <= yInsideAnchor) {
    const t = clamp((scrollY - yEvoEnd) / Math.max(1, yInsideAnchor - yEvoEnd), 0, 1);
    const s = smoothstep(t);
    return {
      fromShape: "evo4",
      toShape: "inside",
      morph: t,
      evolutionPhase: MAX_EVO_STAGE,
      evolutionProgress: 1,
      evolutionStageIndex: MAX_EVO_STAGE,
      cameraY: lerp(-6, -2, s),
      cameraZ: lerp(365, 240, s),
      coolWeight: s * 0.35,
    };
  }

  // Act III Inside -> Cooling Simulator
  if (scrollY <= yCoolingAnchor) {
    const t = clamp((scrollY - yInsideAnchor) / Math.max(1, yCoolingAnchor - yInsideAnchor), 0, 1);
    const s = smoothstep(t);
    return {
      fromShape: "inside",
      toShape: "inside",
      morph: 0,
      evolutionPhase: MAX_EVO_STAGE,
      evolutionProgress: 1,
      evolutionStageIndex: MAX_EVO_STAGE,
      cameraY: lerp(-2, 4 - coolNorm * 14, s),
      cameraZ: lerp(240, 248 + coolNorm * 28, s),
      coolWeight: lerp(0.35, 1.0, s),
    };
  }

  // Act III Cooling -> Act IV Wire Finale approach
  if (scrollY <= yWireAnchor) {
    const t = clamp((scrollY - yCoolingAnchor) / Math.max(1, yWireAnchor - yCoolingAnchor), 0, 1);
    const s = smoothstep(t);
    const finaleMorph = clamp((t - 0.52) / 0.48, 0, 1);
    return {
      fromShape: "inside",
      toShape: "finale",
      morph: finaleMorph,
      evolutionPhase: MAX_EVO_STAGE,
      evolutionProgress: 1,
      evolutionStageIndex: MAX_EVO_STAGE,
      cameraY: lerp(4 - coolNorm * 14, 10, s),
      cameraZ: lerp(248 + coolNorm * 28, 375, s),
      coolWeight: 1 - smoothstep(finaleMorph),
    };
  }

  // Act IV Wire Finale smooth pullback
  const t = clamp((scrollY - yWireAnchor) / Math.max(1, yWireEnd - yWireAnchor), 0, 1);
  const s = smoothstep(t);
  return {
    fromShape: "finale",
    toShape: "finale",
    morph: 0,
    evolutionPhase: MAX_EVO_STAGE,
    evolutionProgress: 1,
    evolutionStageIndex: MAX_EVO_STAGE,
    cameraY: lerp(10, 18, s),
    cameraZ: lerp(375, 455, s),
    coolWeight: 0,
  };
}
