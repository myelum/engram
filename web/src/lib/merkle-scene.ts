/** Renders a rotating filament field with one signal per story at ordinary ledger sizes. */
import { Vector3 } from "three";

type SignalCounts = readonly number[];
const tones = ["#ffdba1", "#ff7b24", "#e69a5d", "#c8c9ec"];
const phi = Math.PI * (3 - Math.sqrt(5));

/** Winding paths follow a perturbed spherical surface with branching radial folds. */
function filament(i: number) {
  const phase = i * phi;
  const start = Math.acos(1 - 2 * ((i + 0.5) / 168));
  return Array.from({ length: 42 }, (_, j) => {
    const t = j / 41;
    const angle = phase + t * (1.05 + 0.35 * Math.sin(phase));
    const lat = start + 0.26 * Math.sin(phase + 5 * t) + 0.036 * Math.sin(j * 0.7 + phase);
    const radius = 0.79 + 0.14 * Math.sin(lat * 4 + angle * 3) + 0.09 * Math.sin(phase * 3.2);
    return new Vector3(
      radius * Math.sin(lat) * Math.cos(angle),
      radius * Math.cos(lat),
      radius * Math.sin(lat) * Math.sin(angle),
    );
  });
}

/** Samples each stage proportionally for very large ledgers to bound the rendering cost. */
function signalPoints(counts: SignalCounts) {
  const total = counts.reduce((sum, value) => sum + value, 0);
  const ratio = Math.min(1, 1600 / Math.max(1, total));
  let index = 0;
  return counts.flatMap((count, stage) =>
    Array.from({ length: Math.round(count * ratio) }, () => {
      const i = index++;
      const lat = Math.acos(1 - 2 * ((i * 0.61803398875 + 0.42) % 1));
      const angle = i * 2.151;
      const radius = 0.85 + 0.15 * Math.sin(angle * 3 + lat * 4);
      return {
        point: new Vector3(
          radius * Math.sin(lat) * Math.cos(angle),
          radius * Math.cos(lat),
          radius * Math.sin(lat) * Math.sin(angle),
        ),
        stage,
      };
    }),
  );
}

/** Starts a capped, visibility-aware animation and returns its teardown. */
export function mountMerkleLattice(host: HTMLElement, reduced: boolean, counts: SignalCounts) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  host.append(canvas);
  const paths = Array.from({ length: 168 }, (_, i) => filament(i));
  const signals = signalPoints(counts);
  let width = 0,
    height = 0,
    elapsed = 0,
    previous = 0,
    frame = 0,
    visible = false;
  function draw() {
    if (!ctx || !width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const size = Math.min(width * 0.45, height * 0.46);
    const a = elapsed * 0.000058 + 0.6;
    const c = Math.cos(a),
      s = Math.sin(a);
    ctx.save();
    ctx.translate(width * 0.5, height * 0.51);
    ctx.rotate(-0.19);
    ctx.scale(size, size);
    const core = ctx.createRadialGradient(-0.12, -0.09, 0, 0, 0, 1.12);
    core.addColorStop(0, "#f7992728");
    core.addColorStop(0.55, "#d8541f22");
    core.addColorStop(0.84, "#f67c2119");
    core.addColorStop(1, "#ed5a0000");
    ctx.fillStyle = core;
    ctx.fillRect(-1.3, -1.3, 2.6, 2.6);
    ctx.globalCompositeOperation = "lighter";
    for (const [i, path] of paths.entries()) {
      const mid = path[21];
      if (!mid) continue;
      const depth = (mid.z * c - mid.x * s + 1) * 0.5;
      ctx.lineWidth = (0.45 + depth * 0.65) / size;
      ctx.strokeStyle = `rgba(255,${110 + (i % 7) * 13},${36 + (i % 31)},${0.09 + 0.63 * depth ** 2})`;
      ctx.beginPath();
      for (const [j, p] of path.entries()) {
        const x = (p.x * c + p.z * s) * 1.16;
        if (!j) ctx.moveTo(x, p.y);
        else ctx.lineTo(x, p.y);
      }
      ctx.stroke();
    }
    // Shorter filaments converge inside the outer shell to give the nucleus depth.
    for (let i = 0; i < paths.length; i += 3) {
      const path = paths[i];
      if (!path) continue;
      ctx.beginPath();
      ctx.moveTo(-0.06, -0.025);
      for (const [j, p] of path.entries()) {
        const t = j / (path.length - 1);
        const bend = Math.sin(t * Math.PI * 2 + i) * 0.055 * t;
        ctx.lineTo((p.x * c + p.z * s) * t * 0.88 - 0.06 * (1 - t), p.y * t * 0.77 + bend);
      }
      ctx.strokeStyle = i % 4 ? "#f0832b3d" : "#ffcf837e";
      ctx.lineWidth = 0.85 / size;
      ctx.stroke();
    }
    const glow = ctx.createRadialGradient(-0.06, -0.025, 0, -0.06, -0.025, 0.27);
    glow.addColorStop(0, "#fff2c8");
    glow.addColorStop(0.065, "#ffcc73cd");
    glow.addColorStop(0.26, "#ff903740");
    glow.addColorStop(1, "#ff730000");
    ctx.fillStyle = glow;
    ctx.fillRect(-0.35, -0.33, 0.6, 0.6);
    for (const { point: p, stage } of signals) {
      const x = (p.x * c + p.z * s) * 1.16,
        depth = (1 + p.z * c - p.x * s) * 0.5;
      ctx.globalAlpha = 0.24 + 0.72 * Math.min(1, Math.max(0, depth));
      ctx.fillStyle = tones[stage] ?? "#ffbc70";
      ctx.beginPath();
      ctx.arc(x, p.y, (1 + depth * 1.3) / size, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
  }
  function tick(now: number) {
    if (!previous || now - previous >= 40) {
      elapsed += previous ? Math.min(now - previous, 80) : 0;
      previous = now;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    previous = 0;
    if (visible && !document.hidden && !reduced) frame = requestAnimationFrame(tick);
  }
  const resize = new ResizeObserver(() => {
    width = host.clientWidth;
    height = host.clientHeight;
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  });
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    sync();
  });
  resize.observe(host);
  observer.observe(host);
  document.addEventListener("visibilitychange", sync);
  return () => {
    resize.disconnect();
    observer.disconnect();
    document.removeEventListener("visibilitychange", sync);
    cancelAnimationFrame(frame);
    canvas.remove();
  };
}
