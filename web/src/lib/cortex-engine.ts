/**
 * GPU-native Three.js WebGL particle & structural filament engine for the Engram Cortex.
 * Precomputes all 12 static 3D shapes once at mount; per-frame animation runs purely via GLSL
 * uniforms and VBO slot swaps (< 0.5 ms JS/frame, zero 5,200-particle CPU loops or GPU uploads).
 */

import * as THREE from "three";
import {
  ALL_SHAPE_KEYS,
  buildAllShapeBuffers,
  buildGixScanArcLines,
  buildParticleSeeds,
  chamberToShapeKey,
  EVO3_TILT_X,
  type ShapeBuffers,
  type ShapeKey,
} from "./cortex-shapes.ts";
import type { ChamberId } from "./showcase-data.ts";

/** Shared mutable director updated by scroll/UI listeners without triggering React re-renders. */
export type SceneDirector = {
  fromShape: ShapeKey;
  toShape: ShapeKey;
  morph: number; // 0..1 continuous blend between fromShape and toShape
  cameraY: number;
  cameraZ: number;
  coolWeight: number; // 0..1 active cooling influence from scroll
  coolingDay: number; // 0..60 continuous float from CoolingSimulator
  activeChamber: ChamberId | null;
};

/** Creates the initial Hero SceneDirector state. */
export function createSceneDirector(): SceneDirector {
  return {
    fromShape: "hero",
    toShape: "evo0",
    morph: 0,
    cameraY: 8,
    cameraZ: 385,
    coolWeight: 0,
    coolingDay: 0,
    activeChamber: null,
  };
}

type Rgb = readonly [number, number, number];
type ThemePalette = {
  readonly heat: readonly Rgb[];
  readonly line: Rgb;
  readonly scan: Rgb;
  readonly isDark: boolean;
};

type GpuShapeSlot = {
  readonly meta: ShapeBuffers;
  readonly posAttr: THREE.BufferAttribute;
  readonly paramAttr: THREE.BufferAttribute;
  readonly linePosAttr: THREE.BufferAttribute;
};

const VERTEX_SHADER = `
  attribute vec3 aPosTo;
  attribute vec4 aParamFrom;
  attribute vec4 aParamTo;
  attribute vec4 aSeed;

  uniform float uPixelRatio;
  uniform float uScale;
  uniform float uTime;
  uniform float uMorph;
  uniform float uCool;
  uniform float uCoolWeight;
  uniform float uCoolIsTo;
  uniform float uScanWeight;
  uniform float uScanIsTo;
  uniform float uEmberWeight;
  uniform float uSweepHead;
  uniform vec3 uPalette[6];

  varying vec3 vColor;
  varying float vAlpha;
  varying float vBokeh;
  varying float vHeat;

  vec3 sampleHeat(float h) {
    float c = clamp(h, 0.0, 1.0) * 5.0;
    float f = fract(c);
    if (c < 1.0) return mix(uPalette[0], uPalette[1], f);
    if (c < 2.0) return mix(uPalette[1], uPalette[2], f);
    if (c < 3.0) return mix(uPalette[2], uPalette[3], f);
    if (c < 4.0) return mix(uPalette[3], uPalette[4], f);
    return mix(uPalette[4], uPalette[5], f);
  }

  void main() {
    float t = smoothstep(0.0, 1.0, uMorph);
    vec3 pos = mix(position, aPosTo, t);
    vec4 prm = mix(aParamFrom, aParamTo, t);

    // Gentle organic swirl during mid-morph
    float swirlAmt = sin(t * 3.14159265) * 15.0;
    float swirlAng = aSeed.x * 6.2831853;
    pos.xy += vec2(cos(swirlAng), sin(swirlAng)) * swirlAmt;

    // Subtle GPU breathing pulse
    float breathe = 1.0 + sin(uTime * 0.72 + aSeed.y * 6.2831853) * 0.02;
    pos *= breathe;

    float heat = prm.x;
    float size = prm.y;
    float alpha = prm.z;

    // 00 · No Memory: subtle fractured ember drift & flicker on GPU
    if (uEmberWeight > 0.001) {
      float shardBias = clamp(prm.w, 0.0, 1.0);
      float driftAmp = mix(10.0, 3.0, shardBias);
      float ph = uTime * (0.48 + aSeed.w * 0.55) + aSeed.y * 6.2831853;
      pos.x += sin(ph) * driftAmp * uEmberWeight;
      pos.y += cos(ph * 0.84 + aSeed.z * 4.2) * driftAmp * 0.82 * uEmberWeight;
      float flick = 0.8 + 0.2 * sin(uTime * (2.1 + aSeed.w * 2.4) + aSeed.x * 12.0);
      alpha *= mix(1.0, flick, uEmberWeight);
    }

    // 03 · Engram v1.1: high-velocity concentric gix ring orbit + blazing radar scan sweep
    if (uScanWeight > 0.001) {
      float ringAng = mix(aParamFrom.w, aParamTo.w, uScanIsTo);
      if (ringAng >= 0.0) {
        // Rotate particle around the Rx(0.54) ring normal axis so it orbits cleanly on its ring
        vec3 axis = vec3(0.0, 0.8577087, 0.5141359);
        float spinDir = aSeed.w > 0.5 ? 1.0 : -1.0;
        float rotA = uTime * (0.32 + aSeed.z * 0.14) * spinDir * uScanWeight;
        float ca = cos(rotA);
        float sa = sin(rotA);
        pos = pos * ca + cross(axis, pos) * sa + axis * dot(axis, pos) * (1.0 - ca);

        float curAng = ringAng - rotA;
        float diff = atan(sin(curAng - uSweepHead), cos(curAng - uSweepHead));
        float pulse = smoothstep(0.78, 0.0, abs(diff)) * uScanWeight;
        heat = min(1.0, heat + pulse * 0.58);
        size += pulse * 2.1;
        alpha = min(1.0, alpha + pulse * 0.45);
      }
    }

    // Act III: GPU thermal half-life cooling & gentle gravitational sediment settling
    if (uCoolWeight > 0.001) {
      float role = mix(aParamFrom.w, aParamTo.w, uCoolIsTo);
      if (role < 0.95) {
        float halfLifeBias = max(0.22, role);
        float warmth = clamp(exp(-uCool * (2.6 / halfLifeBias)), 0.04, 1.0);
        float sedimentY = -132.0 + aSeed.z * aSeed.z * 36.0;
        pos.y = mix(pos.y, mix(sedimentY, pos.y, warmth), uCoolWeight);
        heat = mix(heat, warmth * 0.88, uCoolWeight);
        size = mix(size, 1.15 + warmth * 1.85, uCoolWeight);
        alpha = mix(alpha, 0.28 + warmth * 0.56, uCoolWeight);
      }
    }

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    float dist = max(12.0, -mvPos.z);
    float nearFade = smoothstep(14.0, 70.0, dist);
    float nearSoft = 1.0 - smoothstep(45.0, 140.0, dist);

    vColor = sampleHeat(heat);
    vAlpha = alpha * nearFade;
    vBokeh = nearSoft;
    vHeat = clamp(heat, 0.0, 1.0);

    float pt = size * uPixelRatio * (uScale / dist) * (1.0 + nearSoft * 0.55);
    gl_PointSize = clamp(pt, 1.2, 30.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const FRAGMENT_SHADER = `
  uniform float uStrength;
  uniform float uIsDark;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBokeh;
  varying float vHeat;

  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r2 = dot(d, d);
    if (r2 > 0.25) discard;
    float inner = mix(0.06, 0.015, vBokeh);
    float corona = 1.0 - smoothstep(inner, 0.25, r2);
    float core = 1.0 - smoothstep(0.0, 0.055, r2);
    float hotCore = smoothstep(0.45, 1.0, vHeat) * uIsDark;
    vec3 col = mix(vColor, vColor + vec3(0.16, 0.12, 0.06) * hotCore, core * 0.65);
    float alpha = vAlpha * (corona * 0.72 + core * 0.44) * uStrength;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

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

  const bg = readRgb("--bg-void", [0.035, 0.035, 0.043]);
  const isDark = bg[0] + bg[1] + bg[2] < 1.35;
  const heat: Rgb[] = [
    readRgb("--heat-0", isDark ? [0.43, 0.43, 0.45] : [0.39, 0.39, 0.41]),
    readRgb("--heat-1", isDark ? [0.52, 0.5, 0.49] : [0.36, 0.35, 0.34]),
    readRgb("--heat-2", isDark ? [0.62, 0.57, 0.51] : [0.38, 0.34, 0.3]),
    readRgb("--heat-3", isDark ? [0.73, 0.62, 0.48] : [0.43, 0.34, 0.25]),
    readRgb("--heat-4", isDark ? [0.84, 0.67, 0.42] : [0.51, 0.34, 0.18]),
    readRgb("--heat-5", isDark ? [0.95, 0.74, 0.38] : [0.59, 0.35, 0.12]),
  ];
  const line = heat[2] ?? readRgb("--heat-2", [0.58, 0.54, 0.5]);
  const scan = heat[5] ?? readRgb("--accent", [0.92, 0.72, 0.38]);
  return { heat, line, scan, isDark };
}

function buildGpuSlots(): Readonly<Record<ShapeKey, GpuShapeSlot>> {
  const raw = buildAllShapeBuffers();
  const slots = {} as Record<ShapeKey, GpuShapeSlot>;
  for (const key of ALL_SHAPE_KEYS) {
    const meta = raw[key];
    slots[key] = {
      meta,
      posAttr: new THREE.BufferAttribute(meta.positions, 3).setUsage(THREE.StaticDrawUsage),
      paramAttr: new THREE.BufferAttribute(meta.params, 4).setUsage(THREE.StaticDrawUsage),
      linePosAttr: new THREE.BufferAttribute(meta.linePositions, 3).setUsage(THREE.StaticDrawUsage),
    };
  }
  return slots;
}

export type MountedCortex = {
  readonly renderStaticNow: () => void;
  readonly refreshTheme: () => void;
  readonly dispose: () => void;
};

/** Mounts the GPU-native Three.js Engram Cortex onto `canvas`. Returns `null` if WebGL fails. */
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
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
  } catch {
    return null;
  }

  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(pixelRatio);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 8, 2200);
  camera.position.set(0, 8, 385);

  const cortexGroup = new THREE.Group();
  scene.add(cortexGroup);

  // Precompute all 12 static GPU shape slots ONCE at mount
  const slots = buildGpuSlots();
  const seedAttr = new THREE.BufferAttribute(buildParticleSeeds(), 4).setUsage(
    THREE.StaticDrawUsage,
  );

  let boundFrom: ShapeKey = "hero";
  let boundTo: ShapeKey = "evo0";

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", slots[boundFrom].posAttr);
  geometry.setAttribute("aPosTo", slots[boundTo].posAttr);
  geometry.setAttribute("aParamFrom", slots[boundFrom].paramAttr);
  geometry.setAttribute("aParamTo", slots[boundTo].paramAttr);
  geometry.setAttribute("aSeed", seedAttr);

  const paletteUniform = Array.from({ length: 6 }, () => new THREE.Vector3(1, 0.7, 0.35));
  const uniforms = {
    uPixelRatio: { value: pixelRatio },
    uScale: { value: 360 },
    uTime: { value: 0 },
    uMorph: { value: 0 },
    uCool: { value: 0 },
    uCoolWeight: { value: 0 },
    uCoolIsTo: { value: 0 },
    uScanWeight: { value: 0 },
    uScanIsTo: { value: 0 },
    uEmberWeight: { value: 0 },
    uSweepHead: { value: 0 },
    uPalette: { value: paletteUniform },
    uStrength: { value: 0.82 },
    uIsDark: { value: 1 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  cortexGroup.add(points);

  // Two static structural filament meshes that cross-fade with uMorph (zero buffer uploads per frame)
  const lineGeomFrom = new THREE.BufferGeometry();
  lineGeomFrom.setAttribute("position", slots[boundFrom].linePosAttr);
  lineGeomFrom.setDrawRange(0, slots[boundFrom].meta.lineVertexCount);
  const lineMatFrom = new THREE.LineBasicMaterial({
    color: new THREE.Color(1, 0.7, 0.38),
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    depthTest: false,
  });
  const linesFrom = new THREE.LineSegments(lineGeomFrom, lineMatFrom);
  linesFrom.frustumCulled = false;
  cortexGroup.add(linesFrom);

  const lineGeomTo = new THREE.BufferGeometry();
  lineGeomTo.setAttribute("position", slots[boundTo].linePosAttr);
  lineGeomTo.setDrawRange(0, slots[boundTo].meta.lineVertexCount);
  const lineMatTo = new THREE.LineBasicMaterial({
    color: new THREE.Color(1, 0.7, 0.38),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
  });
  const linesTo = new THREE.LineSegments(lineGeomTo, lineMatTo);
  linesTo.frustumCulled = false;
  cortexGroup.add(linesTo);

  // Dedicated GPU-rotated orbital scan beam for 03 · Engram v1.1 concentric gix rings
  const scanTiltGroup = new THREE.Group();
  scanTiltGroup.rotation.x = EVO3_TILT_X;
  cortexGroup.add(scanTiltGroup);

  const scanGeom = new THREE.BufferGeometry();
  scanGeom.setAttribute(
    "position",
    new THREE.BufferAttribute(buildGixScanArcLines(), 3).setUsage(THREE.StaticDrawUsage),
  );
  const scanMat = new THREE.LineBasicMaterial({
    color: new THREE.Color(1, 0.9, 0.65),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
  });
  const scanLines = new THREE.LineSegments(scanGeom, scanMat);
  scanLines.frustumCulled = false;
  scanTiltGroup.add(scanLines);

  let palette = readCssPalette();
  let width = window.innerWidth;
  let height = window.innerHeight;
  let simTime = 0;
  let rafId = 0;
  let disposed = false;

  const pointer = { targetX: 0, targetY: 0, x: 0, y: 0 };
  const camCurrent = { x: 0, y: 8, z: 385 };
  let groupShiftX = 0;
  let groupAngleY = 0;

  // Smooth time-based override when zooming into/out of an Act III Chamber
  let chamberPrevShape: ShapeKey = "inside";
  let chamberTarget: ChamberId | null = null;
  let chamberBlend = 1;

  function bindSlots(fromKey: ShapeKey, toKey: ShapeKey): void {
    if (fromKey !== boundFrom) {
      boundFrom = fromKey;
      const slot = slots[fromKey];
      geometry.setAttribute("position", slot.posAttr);
      geometry.setAttribute("aParamFrom", slot.paramAttr);
      lineGeomFrom.setAttribute("position", slot.linePosAttr);
      lineGeomFrom.setDrawRange(0, slot.meta.lineVertexCount);
    }
    if (toKey !== boundTo) {
      boundTo = toKey;
      const slot = slots[toKey];
      geometry.setAttribute("aPosTo", slot.posAttr);
      geometry.setAttribute("aParamTo", slot.paramAttr);
      lineGeomTo.setAttribute("position", slot.linePosAttr);
      lineGeomTo.setDrawRange(0, slot.meta.lineVertexCount);
    }
  }

  function applyTheme(): void {
    palette = readCssPalette();
    material.blending = palette.isDark ? THREE.AdditiveBlending : THREE.NormalBlending;
    uniforms.uStrength.value = palette.isDark ? 0.84 : 0.72;
    uniforms.uIsDark.value = palette.isDark ? 1 : 0;
    for (let i = 0; i < 6; i += 1) {
      const rgb = palette.heat[i] ?? palette.line;
      paletteUniform[i]?.set(rgb[0], rgb[1], rgb[2]);
    }
    material.needsUpdate = true;
    lineMatFrom.color.setRGB(palette.line[0], palette.line[1], palette.line[2]);
    lineMatTo.color.setRGB(palette.line[0], palette.line[1], palette.line[2]);
    scanMat.color.setRGB(palette.scan[0], palette.scan[1], palette.scan[2]);
  }

  function resize(): void {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    uniforms.uScale.value = Math.max(260, Math.min(430, height * 0.42));
  }

  function resolveActiveMorph(
    dt: number,
    snap: boolean,
  ): {
    readonly from: ShapeKey;
    readonly to: ShapeKey;
    readonly morph: number;
    readonly camY: number;
    readonly camZ: number;
    readonly coolWeight: number;
  } {
    if (director.activeChamber !== chamberTarget) {
      chamberPrevShape = chamberTarget ? chamberToShapeKey(chamberTarget) : director.fromShape;
      chamberTarget = director.activeChamber;
      chamberBlend = snap ? 1 : 0;
    }

    if (chamberBlend < 1) {
      chamberBlend = snap ? 1 : Math.min(1, chamberBlend + dt * 2.4);
    }

    if (chamberTarget !== null) {
      const targetKey = chamberToShapeKey(chamberTarget);
      return {
        from: chamberPrevShape,
        to: targetKey,
        morph: chamberBlend,
        camY: 2,
        camZ: 258,
        coolWeight: 0,
      };
    }

    if (chamberBlend < 1) {
      return {
        from: chamberPrevShape,
        to: director.fromShape,
        morph: chamberBlend,
        camY: director.cameraY,
        camZ: director.cameraZ,
        coolWeight: director.coolWeight * chamberBlend,
      };
    }

    return {
      from: director.fromShape,
      to: director.toShape,
      morph: director.morph,
      camY: director.cameraY,
      camZ: director.cameraZ,
      coolWeight: director.coolWeight,
    };
  }

  function stepUniformsAndCamera(dt: number, snap: boolean): void {
    const active = resolveActiveMorph(dt, snap);
    bindSlots(active.from, active.to);

    const fromMeta = slots[active.from].meta;
    const toMeta = slots[active.to].meta;
    const smoothT = smoothstep(active.morph);
    const isDesktop = width / Math.max(1, height) >= 1.15;

    // Update GPU uniforms (zero array loops!)
    uniforms.uTime.value = simTime;
    uniforms.uMorph.value = active.morph;
    uniforms.uCool.value = Math.max(0, Math.min(1, director.coolingDay / 60));

    const fromCool = fromMeta.coolEnabled ? 1 - smoothT : 0;
    const toCool = toMeta.coolEnabled ? smoothT : 0;
    uniforms.uCoolWeight.value = active.coolWeight * Math.min(1, fromCool + toCool);
    uniforms.uCoolIsTo.value = toMeta.coolEnabled && !fromMeta.coolEnabled ? 1 : 0;

    const scanWeight =
      (fromMeta.scanEnabled ? 1 - smoothT : 0) + (toMeta.scanEnabled ? smoothT : 0);
    uniforms.uScanWeight.value = scanWeight;
    uniforms.uScanIsTo.value = toMeta.scanEnabled && !fromMeta.scanEnabled ? 1 : 0;

    const emberWeight = (fromMeta.emberDrift ? 1 - smoothT : 0) + (toMeta.emberDrift ? smoothT : 0);
    uniforms.uEmberWeight.value = emberWeight;

    const sweepHead = (simTime * 1.45) % (Math.PI * 2);
    uniforms.uSweepHead.value = sweepHead;

    // Cross-fade static structural filaments smoothly with morph
    const baseLineOpacity = palette.isDark ? 0.22 : 0.26;
    const fromOpacity = (1 - smoothT) * baseLineOpacity;
    const toOpacity = smoothT * baseLineOpacity;
    lineMatFrom.opacity = fromOpacity;
    lineMatTo.opacity = toOpacity;
    linesFrom.visible = fromOpacity > 0.004 && fromMeta.lineVertexCount > 0;
    linesTo.visible = toOpacity > 0.004 && toMeta.lineVertexCount > 0;

    // Orbital scan beam on 03 · Engram v1.1
    scanLines.visible = scanWeight > 0.01;
    scanMat.opacity = scanWeight * (palette.isDark ? 0.65 : 0.75);
    scanLines.rotation.y = -sweepHead;

    // Smooth horizontal gallery framing shift & gentle group rotation
    const targetShiftX = isDesktop
      ? fromMeta.desktopShiftX + (toMeta.desktopShiftX - fromMeta.desktopShiftX) * smoothT
      : 0;
    const shiftEase = snap ? 1 : 1 - Math.exp(-dt * 8);
    groupShiftX += (targetShiftX - groupShiftX) * shiftEase;
    cortexGroup.position.x = groupShiftX;

    const spinSpeed =
      fromMeta.groupSpinSpeed + (toMeta.groupSpinSpeed - fromMeta.groupSpinSpeed) * smoothT;
    const swayAmp =
      fromMeta.swayAmplitude + (toMeta.swayAmplitude - fromMeta.swayAmplitude) * smoothT;
    if (!reducedMotion) {
      groupAngleY += dt * spinSpeed;
    }
    const targetRotY = swayAmp > 0.01 ? Math.sin(simTime * 0.38) * swayAmp : groupAngleY;
    cortexGroup.rotation.y = reducedMotion ? 0 : targetRotY;

    // Continuous camera kinematics with subtle pointer parallax
    const isNarrow = width < 820;
    const mobileBack = isNarrow ? 88 : 0;
    const camEase = snap ? 1 : 1 - Math.exp(-dt * 7.5);
    pointer.x += (pointer.targetX - pointer.x) * (snap ? 1 : Math.min(1, dt * 4.5));
    pointer.y += (pointer.targetY - pointer.y) * (snap ? 1 : Math.min(1, dt * 4.5));

    const parallax = reducedMotion ? 0 : isNarrow ? 8 : 22;
    camCurrent.x += (pointer.x * parallax - camCurrent.x) * camEase;
    camCurrent.y += (active.camY + pointer.y * parallax * 0.65 - camCurrent.y) * camEase;
    camCurrent.z += (active.camZ + mobileBack - camCurrent.z) * camEase;

    camera.position.set(camCurrent.x, camCurrent.y, camCurrent.z);
    camera.lookAt(0, 0, 0);
  }

  function renderFrame(dt: number, snap: boolean): void {
    if (disposed) return;
    stepUniformsAndCamera(dt, snap);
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
  window.addEventListener("resize", onResize, { passive: true });
  window.addEventListener("pointermove", onPointerMove, { passive: true });

  applyTheme();
  resize();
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
      lineGeomFrom.dispose();
      lineGeomTo.dispose();
      lineMatFrom.dispose();
      lineMatTo.dispose();
      scanGeom.dispose();
      scanMat.dispose();
      renderer.dispose();
    },
  };
}
