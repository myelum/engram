/**
 * Persistent full-viewport Three.js WebGL particle & synaptic filament engine for Engram.
 * Drives custom GLSL optical point shaders, exponential spring-damper morphing across Acts I–IV,
 * smooth zoom-in dive / zoom-out camera kinematics, theme-aware blending, and reduced-motion mode.
 */

import * as THREE from "three";
import {
  evaluateParticleTarget,
  PARTICLE_COUNT,
  type ParticleTarget,
  particleSeed,
  type SceneAct,
  SYNAPSE_COUNT,
  writeSynapseSegments,
} from "./cortex-shapes.ts";
import type { ChamberId } from "./showcase-data.ts";

/** Shared mutable frame-rate director updated by scroll/UI listeners without React re-renders. */
export type SceneDirector = {
  act: SceneAct;
  heroDive: number; // 0..1 smooth zoom-in dive from Act I into Act II
  evolutionPhase: number; // 0..4 continuous stage morph
  activeChamber: ChamberId | null;
  coolingDay: number; // 0..60
  finalePullback: number; // 0..1 smooth zoom-out finale
};

export function createSceneDirector(): SceneDirector {
  return {
    act: "hero",
    heroDive: 0,
    evolutionPhase: 0,
    activeChamber: null,
    coolingDay: 0,
    finalePullback: 0,
  };
}

type Rgb = readonly [number, number, number];
type ThemePalette = {
  readonly heat: readonly Rgb[];
  readonly line: Rgb;
  readonly isDark: boolean;
};

const VERTEX_SHADER = `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
  uniform float uPixelRatio;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBokeh;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(12.0, -mvPos.z);
    // Volumetric passage bokeh when particles glide past camera during zoom-in dive
    float nearFade = smoothstep(14.0, 74.0, dist);
    float nearSoft = 1.0 - smoothstep(45.0, 140.0, dist);
    vColor = aColor;
    vAlpha = aAlpha * nearFade;
    vBokeh = nearSoft;
    float pt = aSize * uPixelRatio * (uScale / dist) * (1.0 + nearSoft * 0.65);
    gl_PointSize = clamp(pt, 1.0, 34.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const FRAGMENT_SHADER = `
  uniform float uStrength;
  uniform float uIsDark;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBokeh;

  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r2 = dot(d, d);
    if (r2 > 0.25) discard;
    float inner = mix(0.06, 0.015, vBokeh);
    float corona = 1.0 - smoothstep(inner, 0.25, r2);
    float core = 1.0 - smoothstep(0.0, 0.055, r2);
    vec3 col = mix(vColor, vColor + vec3(0.18, 0.14, 0.09) * uIsDark, core * 0.65);
    float alpha = vAlpha * (corona * 0.72 + core * 0.42) * uStrength;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

function readCssPalette(): ThemePalette {
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  const styles = getComputedStyle(document.documentElement);

  const readRgb = (varName: string, fallback: Rgb): Rgb => {
    if (!ctx) return fallback;
    const raw = styles.getPropertyValue(varName).trim();
    if (!raw) return fallback;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = raw;
    ctx.fillRect(0, 0, 1, 1);
    const px = ctx.getImageData(0, 0, 1, 1).data;
    return [(px[0] ?? 0) / 255, (px[1] ?? 0) / 255, (px[2] ?? 0) / 255];
  };

  const bg = readRgb("--bg-void", [0.05, 0.05, 0.07]);
  const isDark = bg[0] + bg[1] + bg[2] < 1.35;
  const heat: Rgb[] = [
    readRgb("--heat-0", [0.45, 0.47, 0.54]),
    readRgb("--heat-1", [0.56, 0.45, 0.58]),
    readRgb("--heat-2", [0.74, 0.44, 0.42]),
    readRgb("--heat-3", [0.85, 0.54, 0.34]),
    readRgb("--heat-4", [0.95, 0.68, 0.34]),
    readRgb("--heat-5", [1.0, 0.89, 0.65]),
  ];
  const line = readRgb("--accent", isDark ? [0.95, 0.65, 0.34] : [0.62, 0.31, 0.14]);
  return { heat, line, isDark };
}

function sampleHeatRgb(palette: ThemePalette, heat: number, out: [number, number, number]): void {
  const clamped = Math.max(0, Math.min(1, heat));
  const scaled = clamped * (palette.heat.length - 1);
  const idx = Math.min(palette.heat.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const lo = palette.heat[idx] ?? palette.heat[0];
  const hi = palette.heat[idx + 1] ?? lo;
  if (!lo || !hi) return;
  out[0] = lo[0] + (hi[0] - lo[0]) * frac;
  out[1] = lo[1] + (hi[1] - lo[1]) * frac;
  out[2] = lo[2] + (hi[2] - lo[2]) * frac;
}

function computeCameraTarget(director: SceneDirector, isNarrow: boolean): [number, number, number] {
  const mobileBack = isNarrow ? 90 : 0;
  if (director.act === "hero") {
    // Smooth zoom-in dive straight into the outer shell as heroDive advances 0 -> 1
    const dive = Math.max(0, Math.min(1, director.heroDive));
    const z = 390 - dive * 210 + mobileBack;
    const y = 8 - dive * 14;
    return [0, y, z];
  }
  if (director.act === "evolution") {
    const phase = Math.max(0, Math.min(4, director.evolutionPhase));
    const z = 385 - Math.sin((phase / 4) * Math.PI) * 28 + mobileBack;
    const y = 8 - phase * 2;
    return [0, y, z];
  }
  if (director.act === "inside") {
    // Deep interior zoom-in; diving even closer when inspecting a chamber
    const z = director.activeChamber ? 255 + mobileBack * 0.65 : 215 + mobileBack * 0.55;
    return [0, director.activeChamber ? 4 : -4, z];
  }
  if (director.act === "cooling") {
    const cool = Math.max(0, Math.min(1, director.coolingDay / 60));
    const z = 230 + cool * 40 + mobileBack * 0.6;
    const y = 6 - cool * 16;
    return [0, y, z];
  }
  if (director.act === "gateway") {
    return [0, 8, 390 + mobileBack];
  }
  // Act IV: Pull back smoothly to reveal the whole pulsing Engram sphere from afar
  const pull = Math.max(0, Math.min(1, director.finalePullback));
  return [0, 12 + pull * 10, 385 + pull * 105 + mobileBack];
}

export type MountedCortex = {
  readonly renderStaticNow: () => void;
  readonly refreshTheme: () => void;
  readonly dispose: () => void;
};

/** Mounts the Three.js WebGL Cortex onto `canvas`. Returns `null` if WebGL is unavailable. */
export function mountCortexEngine(
  canvas: HTMLCanvasElement,
  director: SceneDirector,
  reducedMotion: boolean,
): MountedCortex | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
    });
  } catch {
    return null;
  }

  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 8, 2200);
  camera.position.set(0, 8, 410);

  // Particle geometry & dynamic GPU attributes
  const geometry = new THREE.BufferGeometry();
  const posArray = new Float32Array(PARTICLE_COUNT * 3);
  const colArray = new Float32Array(PARTICLE_COUNT * 3);
  const sizeArray = new Float32Array(PARTICLE_COUNT);
  const alphaArray = new Float32Array(PARTICLE_COUNT);

  const posAttr = new THREE.BufferAttribute(posArray, 3).setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.BufferAttribute(colArray, 3).setUsage(THREE.DynamicDrawUsage);
  const sizeAttr = new THREE.BufferAttribute(sizeArray, 1).setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alphaArray, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("aColor", colAttr);
  geometry.setAttribute("aSize", sizeAttr);
  geometry.setAttribute("aAlpha", alphaAttr);

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uPixelRatio: { value: pixelRatio },
      uScale: { value: 360 },
      uStrength: { value: 0.78 },
      uIsDark: { value: 1 },
    },
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);

  // Synaptic filament & meridian wireframe overlay
  const linePositions = new Float32Array(SYNAPSE_COUNT * 6);
  const lineGeom = new THREE.BufferGeometry();
  const linePosAttr = new THREE.BufferAttribute(linePositions, 3).setUsage(THREE.DynamicDrawUsage);
  lineGeom.setAttribute("position", linePosAttr);
  const lineMat = new THREE.LineBasicMaterial({
    color: new THREE.Color(1, 0.7, 0.38),
    transparent: true,
    opacity: 0.13,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(lineGeom, lineMat);
  lines.frustumCulled = false;
  scene.add(lines);

  let palette = readCssPalette();
  let width = window.innerWidth;
  let height = window.innerHeight;
  let simTime = 0;
  let rafId = 0;
  let disposed = false;
  const pointer = { targetX: 0, targetY: 0, x: 0, y: 0 };
  const camCurrent = { x: 0, y: 8, z: 410 };
  const wish: ParticleTarget = { x: 0, y: 0, z: 0, heat: 0.6, size: 1.5, alpha: 0.6 };
  const rgb: [number, number, number] = [1, 0.7, 0.35];

  function applyTheme(): void {
    palette = readCssPalette();
    material.blending = palette.isDark ? THREE.AdditiveBlending : THREE.NormalBlending;
    const uniforms = material.uniforms;
    if (uniforms.uStrength) uniforms.uStrength.value = palette.isDark ? 0.78 : 0.66;
    if (uniforms.uIsDark) uniforms.uIsDark.value = palette.isDark ? 1 : 0;
    material.needsUpdate = true;
    lineMat.color.setRGB(palette.line[0], palette.line[1], palette.line[2]);
    lineMat.opacity = palette.isDark ? 0.14 : 0.18;
  }

  function resize(): void {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const uScale = material.uniforms.uScale;
    if (uScale) uScale.value = Math.max(260, Math.min(440, height * 0.42));
  }

  function stepParticles(dt: number, snap: boolean): void {
    const aspect = width / Math.max(1, height);
    const ctx = {
      act: director.act,
      time: simTime,
      evolutionPhase: director.evolutionPhase,
      activeChamber: director.activeChamber,
      coolingDay: director.coolingDay,
      aspect,
    };

    const baseEase = snap ? 1 : 1 - Math.exp(-dt * 4.2);
    const colorEase = snap ? 1 : 1 - Math.exp(-dt * 5.2);

    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      evaluateParticleTarget(i, ctx, wish);
      sampleHeatRgb(palette, wish.heat, rgb);
      const p3 = i * 3;
      const moveEase = snap ? 1 : baseEase * (0.72 + particleSeed(i, 31) * 0.52);

      posArray[p3] = (posArray[p3] ?? 0) + (wish.x - (posArray[p3] ?? 0)) * moveEase;
      posArray[p3 + 1] = (posArray[p3 + 1] ?? 0) + (wish.y - (posArray[p3 + 1] ?? 0)) * moveEase;
      posArray[p3 + 2] = (posArray[p3 + 2] ?? 0) + (wish.z - (posArray[p3 + 2] ?? 0)) * moveEase;

      colArray[p3] = (colArray[p3] ?? 0) + (rgb[0] - (colArray[p3] ?? 0)) * colorEase;
      colArray[p3 + 1] = (colArray[p3 + 1] ?? 0) + (rgb[1] - (colArray[p3 + 1] ?? 0)) * colorEase;
      colArray[p3 + 2] = (colArray[p3 + 2] ?? 0) + (rgb[2] - (colArray[p3 + 2] ?? 0)) * colorEase;

      sizeArray[i] = (sizeArray[i] ?? 1.5) + (wish.size - (sizeArray[i] ?? 1.5)) * colorEase;
      alphaArray[i] = (alphaArray[i] ?? 0.5) + (wish.alpha - (alphaArray[i] ?? 0.5)) * colorEase;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;

    writeSynapseSegments(ctx, linePositions);
    linePosAttr.needsUpdate = true;
  }

  function stepCamera(dt: number, snap: boolean): void {
    const isNarrow = width < 820;
    const [tx, ty, tz] = computeCameraTarget(director, isNarrow);
    const ease = snap ? 1 : 1 - Math.exp(-dt * 3.4);

    pointer.x += (pointer.targetX - pointer.x) * (snap ? 1 : Math.min(1, dt * 4));
    pointer.y += (pointer.targetY - pointer.y) * (snap ? 1 : Math.min(1, dt * 4));

    const parallaxScale = reducedMotion ? 0 : isNarrow ? 10 : 28;
    camCurrent.x += (tx + pointer.x * parallaxScale - camCurrent.x) * ease;
    camCurrent.y += (ty + pointer.y * parallaxScale * 0.72 - camCurrent.y) * ease;
    camCurrent.z += (tz - camCurrent.z) * ease;

    camera.position.set(camCurrent.x, camCurrent.y, camCurrent.z);
    camera.lookAt(0, 0, 0);
  }

  function renderFrame(dt: number, snap: boolean): void {
    if (disposed) return;
    stepParticles(dt, snap);
    stepCamera(dt, snap);
    renderer.render(scene, camera);
  }

  const onResize = () => {
    resize();
    if (reducedMotion) renderFrame(0.016, true);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (reducedMotion) return;
    pointer.targetX = (event.clientX / Math.max(1, width) - 0.5) * 2;
    pointer.targetY = (0.5 - event.clientY / Math.max(1, height)) * 2;
  };

  const onThemeEvent = () => {
    window.requestAnimationFrame(() => {
      if (disposed) return;
      applyTheme();
      if (reducedMotion) renderFrame(0.016, true);
    });
  };

  const themeObserver = new MutationObserver(onThemeEvent);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  const schemeMq = window.matchMedia("(prefers-color-scheme: dark)");
  schemeMq.addEventListener("change", onThemeEvent);
  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onPointerMove, { passive: true });

  applyTheme();
  resize();
  // Snap first frame immediately so hero loads rich with zero blank canvas flash
  renderFrame(0.016, true);

  let lastMs = performance.now();
  if (!reducedMotion) {
    const tick = (now: number) => {
      if (disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastMs) / 1000));
      lastMs = now;
      if (!document.hidden) {
        simTime += dt;
        renderFrame(dt, false);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
  }

  return {
    renderStaticNow: () => {
      if (!disposed) renderFrame(0.016, true);
    },
    refreshTheme: () => {
      applyTheme();
      if (reducedMotion) renderFrame(0.016, true);
    },
    dispose: () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      themeObserver.disconnect();
      schemeMq.removeEventListener("change", onThemeEvent);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      geometry.dispose();
      material.dispose();
      lineGeom.dispose();
      lineMat.dispose();
      renderer.dispose();
    },
  };
}
