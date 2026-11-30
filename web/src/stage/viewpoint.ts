/** Where the reader looks from: the camera pose, pointer parallax and labels pinned in space. */

import { type PerspectiveCamera, Vector3 } from "three";
import { ramp, smooth } from "../lib/progress.ts";
import type { Cloud } from "./cloud.ts";
import { type Pose, SCENES } from "./scenes.ts";
import { type Anchor, anchors, type SceneId } from "./store.ts";
import type { Moment } from "./timeline.ts";

/** Scenes whose particles move out of the pointer's way. */
const INTERACTIVE: ReadonlySet<SceneId> = new Set(["top", "engrave", "handoff", "trust", "start"]);
const FOG = [16, 44, 0.55] as const;

/** Screen offset below centre that puts the subject on its slot in the page. */
function downOf(pose: Pose, height: number): number {
  const slot = pose.slot && document.querySelector(`[data-slot="${pose.slot}"]`);
  if (!slot) return pose.shift[1];
  const box = slot.getBoundingClientRect();
  return (box.top + box.height / 2) / height - 0.5;
}

function createPointer() {
  const state = { x: 0, y: 0, tx: 0, ty: 0, force: 0, active: false };
  const onMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return;
    state.tx = (event.clientX / window.innerWidth) * 2 - 1;
    state.ty = 1 - (event.clientY / window.innerHeight) * 2;
    state.active = true;
  };
  const onLeave = (): void => {
    state.active = false;
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("pointerleave", onLeave);

  return {
    state,
    follow(dt: number, repels: boolean): void {
      const ease = 1 - Math.exp(-dt * 5);
      state.x += (state.tx - state.x) * ease;
      state.y += (state.ty - state.y) * ease;
      state.force += ((state.active && repels ? 1 : 0) - state.force) * ease;
    },
    dispose(): void {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
    },
  };
}

export function createViewpoint(
  camera: PerspectiveCamera,
  canvas: HTMLCanvasElement,
  uniforms: Cloud["uniforms"],
) {
  const pointer = createPointer();
  const look = new Vector3();
  const probe = new Vector3();

  const place = (a: Pose, b: Pose, t: number, reduced: boolean): void => {
    const lerp = (x: number, y: number) => x + (y - x) * t;
    const depth = Math.abs(lerp(a.eye[2] - a.look[2], b.eye[2] - b.look[2]));
    const sway = reduced ? 0 : Math.min(depth, 9) * 0.035;
    camera.position.set(
      lerp(a.eye[0], b.eye[0]) + pointer.state.x * sway,
      lerp(a.eye[1], b.eye[1]) + pointer.state.y * sway * 0.7,
      lerp(a.eye[2], b.eye[2]),
    );
    look.set(lerp(a.look[0], b.look[0]), lerp(a.look[1], b.look[1]), lerp(a.look[2], b.look[2]));
    camera.lookAt(look);
    const [from, to] = [a.fog ?? FOG, b.fog ?? FOG];
    uniforms.uFog.value.set(lerp(from[0], to[0]), lerp(from[1], to[1]), lerp(from[2], to[2]));
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    const right = lerp(a.shift[0], b.shift[0]);
    const down = lerp(downOf(a, height), downOf(b, height));
    camera.setViewOffset(width, height, -right * width, -down * height, width, height);
    camera.updateMatrixWorld();
  };

  /** Projects the pointer onto the subject's plane so particles can step aside. */
  const touch = (): void => {
    probe.set(pointer.state.x, pointer.state.y, 0.5).unproject(camera);
    probe.sub(camera.position).normalize();
    const reach = -camera.position.z / (probe.z || -1);
    probe.multiplyScalar(reach).add(camera.position);
    const force = Number.isFinite(probe.x) ? pointer.state.force : 0;
    uniforms.uPointer.value.set(probe.x, probe.y, force);
  };

  return {
    aim(moment: Moment, dt: number, reduced: boolean): void {
      pointer.follow(dt, INTERACTIVE.has(moment.id) && !reduced);
      const narrow = window.innerWidth < 900;
      const poseOf = (scene: SceneId, at: number): Pose => {
        const local = reduced ? (SCENES[scene].rest ?? 0) : (moment.locals[at] ?? 0);
        return SCENES[scene].pose(local, narrow, camera.aspect);
      };
      const a = poseOf(moment.id, moment.index);
      place(a, poseOf(moment.next, moment.index + 1), smooth(moment.mix), reduced);
      touch();
    },
    /** Labels only the nearest anchor still ahead of the camera, so names never stack. */
    placeAnchors({ ids, position }: Moment): void {
      const ahead = (anchor: Anchor) => camera.position.z - anchor.point[2];
      const upcoming = [...anchors].filter((anchor) => ahead(anchor) > 2.4);
      const nearest = upcoming.sort((a, b) => ahead(a) - ahead(b))[0];
      const far = uniforms.uFog.value.y;
      for (const anchor of anchors) {
        const at = ids.indexOf(anchor.scene);
        const held = at >= 0 && anchor === nearest;
        const weight = held ? Math.max(0, 1 - Math.abs(position - at) * 2.4) : 0;
        const distance = ahead(anchor);
        const shown = weight * ramp(distance, 2.4, 3.6) * (1 - ramp(distance, far - 4, far + 2));
        probe.set(...anchor.point).project(camera);
        const x = ((probe.x + 1) / 2) * canvas.clientWidth;
        const y = Math.max(112, ((1 - probe.y) / 2) * canvas.clientHeight);
        anchor.element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        anchor.element.style.opacity = shown.toFixed(3);
      }
    },
    dispose: pointer.dispose,
  };
}
