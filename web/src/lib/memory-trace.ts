/** Stable particle positions connect a Merkle tree, a symbol index and a boot packet. */
type Point = { x: number; y: number };
const roots: Point[] = [
  { x: 0.5, y: 0.22 },
  { x: 0.28, y: 0.43 },
  { x: 0.72, y: 0.43 },
  ...Array.from({ length: 4 }, (_, i) => ({ x: 0.14 + i * 0.24, y: 0.64 })),
  ...Array.from({ length: 8 }, (_, i) => ({ x: 0.08 + i * 0.12, y: 0.84 })),
];
const total = 1000;
const fract = (n: number) => n - Math.floor(n);
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Distribute fine grains along branches, source lines and the fields of a returned packet. */
function buildTrace(i: number) {
  const r = fract(Math.sin(i * 127.1 + 11) * 43758.5453);
  const v = fract(Math.sin(i * 311.7 + 17) * 13456.791);
  const child = 1 + (i % 14);
  const from = roots[Math.floor((child - 1) / 2)] as Point;
  const to = roots[child] as Point;
  const t = i % 3 === 0 ? 1 : r;
  const tree = {
    x: from.x + (to.x - from.x) * t + (v - 0.5) * 0.017,
    y: from.y + (to.y - from.y) * t + (r - 0.5) * 0.038,
  };
  const line = i % 14;
  const indent = [0, 0.07, 0.07, 0.14, 0.14, 0.07, 0][line % 7] ?? 0;
  const index = {
    x: 0.14 + indent + r * (0.35 + 0.32 * fract(line * 0.61)),
    y: 0.17 + line * 0.049 + (v - 0.5) * 0.012,
  };
  const row = i % 3;
  const packet = {
    x: 0.51 + r * ([0.26, 0.17, 0.22][row] ?? 0.2),
    y: 0.32 + row * 0.19 + (v - 0.5) * 0.048,
  };
  return { tree, index, packet, bright: 0.42 + 0.58 * v, highlight: line === 5 || line === 6, r };
}
const grains = Array.from({ length: total }, (_, i) => buildTrace(i));

/** Fade diagram annotations in near each rest position, leaving the intermediate forms open. */
function annotate(ctx: CanvasRenderingContext2D, width: number, height: number, phase: number) {
  const chapter = Math.round(phase);
  ctx.globalAlpha = Math.max(0, 1 - Math.abs(phase - chapter) * 2.7);
  ctx.font = `500 ${Math.max(10, Math.min(15, width * 0.026))}px ui-monospace,monospace`;
  ctx.textBaseline = "middle";
  const tag = (label: string, x: number, y: number) => {
    const left = x * width,
      center = y * height;
    ctx.fillStyle = "#1c1411";
    ctx.fillRect(left - 4, center - 10, ctx.measureText(label).width + 8, 20);
    ctx.fillStyle = "#ffdfb6";
    ctx.fillText(label, left, center);
  };
  if (chapter === 0) {
    tag("snapshot", 0.51, 0.16);
    tag("bucket", 0.73, 0.41);
    tag("revision", 0.09, 0.91);
  } else if (chapter === 1) {
    tag("src/core/heat.rs", 0.14, 0.095);
    tag("fn compute_heat", 0.16, 0.443);
  } else {
    tag("boot", 0.19, 0.16);
    for (const [i, label] of ["hot[]", "ready[]", "latestHandoff"].entries()) {
      tag(label, 0.19, 0.32 + i * 0.19);
    }
  }
  ctx.globalAlpha = 1;
}

/** Redraws only on progress or size changes, with coordinates normalized to the figure. */
export function paintMemoryTrace(canvas: HTMLCanvasElement, progress: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const dpr = Math.min(devicePixelRatio, 2);
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const phase = Math.min(2, Math.max(0, progress));
  const first = phase <= 1;
  const t = smooth(first ? phase : phase - 1);
  const bend = Math.sin(t * Math.PI);
  const guide = (x: number, y: number, width: number, height: number, alpha: number) => {
    ctx.strokeStyle = `rgba(255,166,93,${alpha})`;
    ctx.strokeRect(x * w, y * h, width * w, height * h);
  };
  guide(0.1, 0.16 + phase * 0.02, 0.8, 0.67, 0.1);
  guide(0.12, 0.17 + 5 * 0.049 - 0.018, 0.76, 0.09, 0.6 * (1 - Math.abs(phase - 1)));
  guide(0.16, 0.16, 0.68, 0.74, Math.max(0, phase - 1) * 0.72);
  for (const g of grains) {
    const a = first ? g.tree : g.index,
      b = first ? g.index : g.packet;
    const x = (a.x + (b.x - a.x) * t + Math.sin(g.r * 6.28) * bend * 0.05) * w;
    const y = (a.y + (b.y - a.y) * t + Math.cos(g.r * 6.28) * bend * 0.11) * h;
    ctx.globalAlpha = g.bright;
    ctx.fillStyle = g.highlight ? "#ffe6ac" : g.r > 0.64 ? "#fbc57e" : "#ff8336";
    const radius = (g.highlight ? 1.7 : 1.3) * Math.max(0.85, Math.min(1.45, w / 510));
    ctx.fillRect(x, y, radius, radius);
  }
  annotate(ctx, w, h, phase);
}
