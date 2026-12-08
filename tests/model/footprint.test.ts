import { describe, expect, it } from 'vitest';
import { footprintGeometry } from '../../src/model/footprint';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';

describe('footprintGeometry', () => {
  it('fits the outer rounded rectangle inside the padded viewBox', () => {
    const geo = footprintGeometry({ ...DEFAULT_PARAMS, width: 200, depth: 100, cornerRadius: 12 }, 44, 4);
    expect(geo.rect.x).toBeGreaterThanOrEqual(4);
    expect(geo.rect.y).toBeGreaterThanOrEqual(4);
    expect(geo.rect.x + geo.rect.width).toBeLessThanOrEqual(40.001);
    expect(geo.rect.y + geo.rect.height).toBeLessThanOrEqual(40.001);
    expect(geo.rect.width).toBeCloseTo(36, 5);
    expect(geo.rect.height).toBeCloseTo(18, 5);
    expect(geo.rect.rx).toBeGreaterThan(0);
  });

  it('draws active divider runs and omits removed pieces', () => {
    const withDividers: BoxParams = {
      ...DEFAULT_PARAMS,
      dividers: {
        ...DEFAULT_PARAMS.dividers,
        x: { mode: 'count', count: 2 },
        y: { mode: 'count', count: 1 },
        removed: [],
      },
    };
    const full = footprintGeometry(withDividers);
    expect(full.lines).toHaveLength(3); // 2 full X runs + 1 full Y run

    const partial: BoxParams = {
      ...withDividers,
      dividers: {
        ...withDividers.dividers,
        removed: [['x', 0, 0]],
      },
    };
    const merged = footprintGeometry(partial);
    expect(merged.lines).toHaveLength(3);
    // Removed front piece of X divider 0 -> its run spans only the back half (smaller y range in SVG coords).
    expect(Math.abs(merged.lines[0].y2 - merged.lines[0].y1)).toBeLessThan(Math.abs(full.lines[0].y2 - full.lines[0].y1));
  });
});
