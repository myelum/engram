/** A formation is one target arrangement of every particle: position, spin, colour and size. */

export const INK = { heat: 0, ink: 1, fail: 2, ok: 3 } as const;

export type Formation = {
  readonly count: number;
  /** x, y, z, spin (rad/s) per particle. */
  readonly pos: Float32Array;
  /** x, y of the axis each particle spins around. */
  readonly pivot: Float32Array;
  /** heat 0..1, ink kind, alpha per particle. */
  readonly tint: Float32Array;
  readonly size: Float32Array;
};

export type Particle = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly spin?: number;
  readonly pivot?: readonly [number, number];
  readonly heat?: number;
  readonly ink?: number;
  readonly alpha: number;
  readonly size?: number;
};

export function createFormation(count: number): Formation {
  return {
    count,
    pos: new Float32Array(count * 4),
    pivot: new Float32Array(count * 2),
    tint: new Float32Array(count * 3),
    size: new Float32Array(count),
  };
}

export function place(formation: Formation, index: number, particle: Particle): void {
  formation.pos.set([particle.x, particle.y, particle.z, particle.spin ?? 0], index * 4);
  formation.pivot.set(particle.pivot ?? [0, 0], index * 2);
  formation.tint.set([particle.heat ?? 0, particle.ink ?? INK.heat, particle.alpha], index * 3);
  formation.size[index] = particle.size ?? 1.6;
}
