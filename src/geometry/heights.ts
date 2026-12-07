import type { Derived } from '../model/derive';

/** Rim height at perimeter parameter p (see path.ts for how p maps to walls and corners). */
export function heightAt(p: number, d: Pick<Derived, 'wallEnds' | 'cornerTransition'>): number {
  const pp = ((p % 8) + 8) % 8;
  const k = Math.min(3, Math.floor(pp / 2));
  const local = pp - 2 * k;
  const wall = d.wallEnds[k];
  if (local < 1) return lerp(wall.start, wall.end, local);
  const next = d.wallEnds[(k + 1) % 4];
  const u = local - 1;
  const f = d.cornerTransition === 'smooth' ? u * u * (3 - 2 * u) : u;
  return lerp(wall.end, next.start, f);
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
