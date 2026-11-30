/** GLSL for the particle cloud and the amnesia token tiles. Colours stay in sRGB. */

export const PARTICLE_VERTEX = /* glsl */ `
attribute vec4 aFrom;
attribute vec4 aTo;
attribute vec2 oFrom;
attribute vec2 oTo;
attribute vec3 tFrom;
attribute vec3 tTo;
attribute float sFrom;
attribute float sTo;
attribute float aSeed;
uniform float uMix, uTime, uReveal, uDpr, uScale, uDim;
uniform vec3 uPointer;
uniform vec3 uFog;
uniform vec3 uRamp[6];
uniform vec3 uInk, uFail, uOk;
varying vec3 vColor;
varying float vAlpha;

vec3 spin(vec4 p, vec2 axis) {
  float a = p.w * uTime;
  float c = cos(a), s = sin(a);
  vec2 q = p.xy - axis;
  return vec3(axis + vec2(c * q.x - s * q.y, s * q.x + c * q.y), p.z);
}
vec3 swirl(vec3 p) {
  return vec3(sin(p.y * 1.7 + p.z * 2.3), sin(p.z * 1.9 + p.x * 1.3), sin(p.x * 2.1 + p.y * 1.1));
}
vec3 ramp(float h) {
  float x = clamp(h, 0.0, 1.0) * 5.0;
  int i = int(min(floor(x), 4.0));
  return mix(uRamp[i], uRamp[i + 1], x - float(i));
}
vec3 tint(vec3 t) {
  if (t.y < 0.5) return ramp(t.x);
  if (t.y < 1.5) return uInk;
  if (t.y < 2.5) return uFail;
  return uOk;
}

void main() {
  float m = clamp(uMix * 1.45 - aSeed * 0.45, 0.0, 1.0);
  m = m * m * (3.0 - 2.0 * m);
  vec3 p = mix(spin(aFrom, oFrom), spin(aTo, oTo), m);
  float flight = sin(m * 3.14159265);
  p += swirl(p * 0.8 + aSeed * 12.0 + uTime * 0.12) * flight * 0.75;

  float r = clamp(uReveal * 2.2 - aSeed * 0.25 - min(length(p.xy), 5.0) * 0.17, 0.0, 1.0);
  r = 1.0 - pow(1.0 - r, 3.0);
  vec3 scattered = p * 1.9 + swirl(vec3(aSeed * 31.0, aSeed * 17.0, aSeed * 23.0)) * 2.4;
  p = mix(scattered, p, r);

  vec2 d = p.xy - uPointer.xy;
  float near = exp(-dot(d, d) * 7.0) * uPointer.z;
  p.xy += normalize(d + vec2(0.0001)) * near * 0.11;
  p.z += near * 0.16;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = max(0.1, -mv.z);
  float size = mix(sFrom, sTo, m);
  gl_PointSize = min(size * uScale * uDpr * (6.5 / depth), 22.0 * uDpr);
  gl_Position = projectionMatrix * mv;

  vColor = mix(tint(tFrom), tint(tTo), m) * (1.0 + near * 0.5);
  float alpha = mix(tFrom.z, tTo.z, m);
  alpha *= smoothstep(0.6, 2.8, depth);
  alpha *= 1.0 - smoothstep(uFog.x, uFog.y, depth) * uFog.z;
  vAlpha = alpha * uDim * mix(0.15, 1.0, r);
}
`;

export const PARTICLE_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.3, d) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
}
`;

export const TILE_VERTEX = /* glsl */ `
attribute float aOrder;
varying vec2 vUv;
varying float vOrder;
void main() {
  vUv = uv;
  vOrder = aOrder;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

export const TILE_FRAGMENT = /* glsl */ `
uniform float uCount, uOpacity, uFocus;
uniform vec4 uEdge;
uniform vec3 uColor, uHot;
varying vec2 vUv;
varying float vOrder;
void main() {
  vec2 cell = fract(vUv * 64.0) - 0.5;
  float width = fwidth(vUv.x * 64.0);
  float dot_ = 1.0 - smoothstep(0.34 - width, 0.34 + width, length(cell));
  float coverage = 0.36;
  float ink = mix(dot_, coverage, clamp((width - 0.45) * 2.2, 0.0, 1.0));
  float shown = smoothstep(0.4, 0.6, uCount - vOrder);
  float lead = step(vOrder, 0.5);
  float held = mix(1.0, 0.22, uFocus * (1.0 - lead));
  ink = mix(ink, 0.95, lead * uFocus);
  vec3 color = mix(uColor, uHot, lead * uFocus);
  float clear = smoothstep(uEdge.x, uEdge.y, gl_FragCoord.x) * smoothstep(uEdge.z, uEdge.w, gl_FragCoord.y);
  float a = ink * shown * held * uOpacity * mix(0.07, 1.0, clear);
  if (a < 0.004) discard;
  gl_FragColor = vec4(color, a);
}
`;
