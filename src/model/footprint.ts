import { derive, dividerRuns } from './derive';
import type { BoxParams } from './schema';

export type FootprintLine = { x1: number; y1: number; x2: number; y2: number };

export type FootprintGeometry = {
  size: number;
  rect: { x: number; y: number; width: number; height: number; rx: number };
  lines: FootprintLine[];
  strokeWidth: number;
};

/**
 * Pure 2D top-down footprint SVG geometry (outer rounded rect + active divider runs) for project list thumbnails.
 * Derived from `derive()` so clamped dimensions, corner radii and removed divider pieces match the 3D box.
 */
export function footprintGeometry(params: BoxParams, size = 44, pad = 4): FootprintGeometry {
  const d = derive(params);
  const inner = Math.max(1, size - 2 * pad);
  const scale = Math.min(inner / Math.max(1, d.outerW), inner / Math.max(1, d.outerD));
  const width = d.outerW * scale;
  const height = d.outerD * scale;
  const x = (size - width) / 2;
  const y = (size - height) / 2;
  const rx = Math.min(width / 2, height / 2, Math.max(0, d.rOuter * scale));
  const cx = size / 2;
  const cy = size / 2;

  const lines: FootprintLine[] = dividerRuns(d).map((r) =>
    r.axis === 'x'
      ? { x1: cx + r.at * scale, x2: cx + r.at * scale, y1: cy - r.from * scale, y2: cy - r.to * scale }
      : { y1: cy - r.at * scale, y2: cy - r.at * scale, x1: cx + r.from * scale, x2: cx + r.to * scale },
  );

  return {
    size,
    rect: { x, y, width, height, rx },
    lines,
    strokeWidth: Math.max(1, Math.min(2.5, d.dividers.thickness * scale)),
  };
}
