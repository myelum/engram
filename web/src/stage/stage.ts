/** The WebGL stage: one renderer behind the page, redrawn each frame from the scroll position. */

import { PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { createCloud } from "./cloud.ts";
import { readPalette } from "./palette.ts";
import { createProps } from "./props.ts";
import { stageStore } from "./store.ts";
import { createChoreography, createTimeline } from "./timeline.ts";
import { createViewpoint } from "./viewpoint.ts";

const narrow = (): boolean => window.innerWidth < 900;

function createRig(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "high-performance",
  });
  const world = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.05, 120);
  const cloud = createCloud(narrow() ? 16_384 : 49_152);
  world.add(cloud.points);
  return {
    canvas,
    renderer,
    world,
    camera,
    cloud,
    props: createProps(world),
    timeline: createTimeline(),
    choreography: createChoreography(cloud, narrow),
    viewpoint: createViewpoint(camera, canvas, cloud.uniforms),
  };
}

type Rig = ReturnType<typeof createRig>;

type Clock = {
  time: number;
  /** Load animation, 0 to 1. */
  reveal: number;
  reduced: boolean;
};

function drawFrame(rig: Rig, clock: Clock, dt: number): void {
  const moment = rig.timeline.advance(dt, clock.reduced);
  if (!moment) return;
  if (!clock.reduced) clock.time += dt;
  clock.reveal = clock.reduced ? 1 : Math.min(1, clock.reveal + dt / 2.8);
  rig.choreography.bind(moment, dt);
  rig.cloud.uniforms.uTime.value = clock.time;
  rig.cloud.uniforms.uReveal.value = clock.reveal;
  rig.viewpoint.aim(moment, dt, clock.reduced);
  rig.props.dress({
    moment,
    camera: rig.camera,
    fog: rig.cloud.uniforms.uFog.value,
    clock: clock.time,
    reveal: clock.reveal,
  });
  rig.viewpoint.placeAnchors(moment);
  rig.renderer.render(rig.world, rig.camera);
}

function fitCanvas(rig: Rig, dpr: number): void {
  const width = rig.canvas.clientWidth || window.innerWidth;
  const height = rig.canvas.clientHeight || window.innerHeight;
  rig.renderer.setPixelRatio(dpr);
  rig.renderer.setSize(width, height, false);
  rig.camera.aspect = width / height;
  rig.cloud.uniforms.uDpr.value = dpr;
  // Narrow screens view from further back; larger points keep the line work visible.
  const scale = Math.min(1.25, Math.max(0.8, height / 900));
  rig.cloud.uniforms.uScale.value = scale * (narrow() ? 1.3 : 1);
  rig.choreography.forget("releases");
  rig.props.layout(narrow(), rig.renderer.domElement.width, rig.renderer.domElement.height);
}

export function createStage(canvas: HTMLCanvasElement) {
  const rig = createRig(canvas);
  const clock: Clock = { time: 0, reveal: 0, reduced: false };
  let dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  let frame = 0;
  let last = 0;
  let slow = 0;

  const applyPalette = (): void => {
    const palette = readPalette();
    rig.cloud.setPalette(palette);
    rig.props.setPalette(palette);
  };
  const resize = (): void => fitCanvas(rig, dpr);
  const draw = (now: number): void => {
    frame = requestAnimationFrame(draw);
    const spent = now - (last || now);
    last = now;
    drawFrame(rig, clock, Math.min(0.05, spent / 1000));
    // A device that keeps missing frames gets a lighter canvas.
    slow = spent > 28 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 80 && dpr > 1) {
      dpr = Math.max(1, dpr - 0.35);
      slow = 0;
      resize();
    }
  };
  const onVisibility = (): void => {
    cancelAnimationFrame(frame);
    last = 0;
    if (!document.hidden) frame = requestAnimationFrame(draw);
  };
  const unsubscribe = stageStore.subscribe((_, changed) => {
    rig.choreography.invalidate(changed, clock.reduced);
    if (changed.includes("engraveSeed")) rig.props.rebuild(["engrave"]);
    if (changed.includes("headSeed")) rig.props.rebuild(["top", "ledger", "start"]);
  });

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("resize", resize);
  resize();
  applyPalette();
  frame = requestAnimationFrame(draw);

  return {
    refreshTheme: applyPalette,
    setReducedMotion(value: boolean): void {
      clock.reduced = value;
      if (value) clock.time = 0;
    },
    dispose(): void {
      cancelAnimationFrame(frame);
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", resize);
      rig.viewpoint.dispose();
      rig.props.dispose();
      rig.cloud.dispose();
      rig.renderer.dispose();
    },
  };
}

export type Stage = ReturnType<typeof createStage>;
