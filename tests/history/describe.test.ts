import { describe, expect, it } from 'vitest';
import { describeChanges, formatChangeSummary } from '../../src/history/describe';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';

describe('describeChanges', () => {
  it('returns an empty list for identical params', () => {
    expect(describeChanges(DEFAULT_PARAMS, { ...DEFAULT_PARAMS })).toEqual([]);
  });

  it('produces exact descriptions for width, lid, and single-wall height changes', () => {
    const after: BoxParams = {
      ...DEFAULT_PARAMS,
      width: 100,
      walls: {
        ...DEFAULT_PARAMS.walls,
        front: { mode: 'flat', height: 30 },
      },
      lid: {
        ...DEFAULT_PARAMS.lid,
        mode: 'hinged',
      },
    };

    expect(describeChanges(DEFAULT_PARAMS, after)).toEqual([
      'Width 120 → 100 mm',
      'Front 50 → 30 mm',
      'Lid none → hinged',
    ]);
  });

  it('collapses uniform height changes and summarizes dividers, rim, and printer', () => {
    const after: BoxParams = {
      ...DEFAULT_PARAMS,
      walls: {
        front: { mode: 'flat', height: 65.5 },
        right: { mode: 'flat', height: 65.5 },
        back: { mode: 'flat', height: 65.5 },
        left: { mode: 'flat', height: 65.5 },
      },
      rim: { ...DEFAULT_PARAMS.rim, style: 'lip' },
      dividers: {
        ...DEFAULT_PARAMS.dividers,
        x: { mode: 'count', count: 2 },
        y: { mode: 'count', count: 1 },
      },
      printer: { bedX: 220, bedY: 220, bedZ: 250 },
    };

    expect(describeChanges(DEFAULT_PARAMS, after)).toEqual([
      'Height 50 → 65.5 mm',
      'Rim flat → lip',
      'Dividers 0×0 → 2×1',
      'Printer 256×256 → 220×220 mm',
    ]);
  });

  it('formats summaries up to 3 changes and truncates extra changes with and N more', () => {
    expect(formatChangeSummary([])).toBe('');
    expect(formatChangeSummary(['Width 120 → 100 mm', 'Lid none → hinged'])).toBe(
      'Width 120 → 100 mm · Lid none → hinged',
    );
    expect(
      formatChangeSummary(['Width 120 → 100 mm', 'Height 50 → 60 mm', 'Rim flat → lip', 'Dividers 0×0 → 2×1', 'Lid none → hinged']),
    ).toBe('Width 120 → 100 mm · Height 50 → 60 mm · Rim flat → lip and 2 more');
  });
});
