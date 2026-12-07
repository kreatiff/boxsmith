import type { BoxParams } from './schema';

export type HeightPreset = {
  id: string;
  label: string;
  walls: BoxParams['walls'];
  cornerTransition?: BoxParams['cornerTransition'];
};

const flat = (height: number) => ({ mode: 'flat' as const, height });
const auto = { mode: 'auto' as const };

/** Wall-height presets. `max` is the tallest wall in mm; shorter walls scale from it. */
export function heightPresets(max: number): HeightPreset[] {
  const lo = Math.max(5, Math.round(max * 0.45));
  return [
    { id: 'flat', label: 'Flat', walls: { front: flat(max), right: flat(max), back: flat(max), left: flat(max) } },
    { id: 'scoop-front', label: 'Scoop front', walls: { front: flat(lo), right: auto, back: flat(max), left: auto } },
    { id: 'scoop-both', label: 'Scoop ends', walls: { front: flat(lo), right: flat(max), back: flat(lo), left: flat(max) } },
    {
      id: 'diagonal',
      label: 'Diagonal',
      walls: {
        front: { mode: 'slope', start: lo, end: max },
        right: { mode: 'slope', start: max, end: max },
        back: { mode: 'slope', start: max, end: lo },
        left: { mode: 'slope', start: lo, end: lo },
      },
    },
    { id: 'tray', label: 'Tray', walls: { front: flat(lo), right: flat(lo), back: flat(lo), left: flat(lo) } },
  ];
}

export type DesignPreset = { id: string; label: string; params: Partial<BoxParams> };

/** Whole-design starting points. Missing fields fall back to defaults when loaded. */
export const DESIGN_PRESETS: DesignPreset[] = [
  { id: 'default', label: 'Plain box', params: {} },
  {
    id: 'scoop',
    label: 'Scoop-front box',
    params: {
      width: 120,
      depth: 80,
      walls: { front: { mode: 'flat', height: 40 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 90 }, left: { mode: 'auto' } },
      rim: { style: 'bead', size: 3.2, clearance: 0.2 },
      dividers: { x: { mode: 'count', count: 1 }, y: { mode: 'count', count: 0 }, thickness: 1.2, heightMode: 'follow', heightValue: 30, followOffset: 0, removed: [] },
    },
  },
  {
    id: 'organiser',
    label: 'Parts organiser (3×2)',
    params: {
      width: 150,
      depth: 100,
      cornerRadius: 6,
      walls: { front: { mode: 'flat', height: 35 }, right: { mode: 'flat', height: 35 }, back: { mode: 'flat', height: 35 }, left: { mode: 'flat', height: 35 } },
      rim: { style: 'rounded', size: 0.8, clearance: 0.2 },
      dividers: { x: { mode: 'count', count: 2 }, y: { mode: 'count', count: 1 }, thickness: 1.2, heightMode: 'percent', heightValue: 80, followOffset: 0, removed: [] },
    },
  },
  {
    id: 'stackable',
    label: 'Stackable box',
    params: {
      width: 100,
      depth: 70,
      wallThickness: 2.4,
      floorThickness: 2,
      cornerRadius: 6,
      walls: { front: { mode: 'flat', height: 40 }, right: { mode: 'flat', height: 40 }, back: { mode: 'flat', height: 40 }, left: { mode: 'flat', height: 40 } },
      rim: { style: 'lip', size: 1.5, clearance: 0.2 },
    },
  },
  {
    id: 'hinged',
    label: 'Hinged-lid box',
    params: {
      width: 100,
      depth: 70,
      wallThickness: 2,
      floorThickness: 2,
      cornerRadius: 6,
      walls: { front: { mode: 'flat', height: 40 }, right: { mode: 'flat', height: 40 }, back: { mode: 'flat', height: 40 }, left: { mode: 'flat', height: 40 } },
      rim: { style: 'rounded', size: 0.8, clearance: 0.2 },
      lid: { mode: 'hinged', thickness: 2, clearance: 0.2, pinDiameter: 1.75, pinClearance: 0.25, knuckles: 3, latch: { mode: 'one', width: 12, offset: 30, armLength: 10 }, magnet: { mode: 'none', diameter: 6, thickness: 2, clearance: 0.1, offset: 30 } },
    },
  },
  {
    id: 'stack-lid',
    label: 'Stackable box with hinged lid',
    params: {
      width: 110,
      depth: 75,
      wallThickness: 2.4,
      floorThickness: 2,
      cornerRadius: 6,
      walls: { front: { mode: 'flat', height: 35 }, right: { mode: 'flat', height: 35 }, back: { mode: 'flat', height: 35 }, left: { mode: 'flat', height: 35 } },
      rim: { style: 'lip', size: 1.5, clearance: 0.2 },
      lid: { mode: 'hinged', thickness: 2.5, clearance: 0.2, pinDiameter: 1.75, pinClearance: 0.25, knuckles: 3, latch: { mode: 'two', width: 12, offset: 30, armLength: 10 }, magnet: { mode: 'none', diameter: 6, thickness: 2, clearance: 0.1, offset: 30 } },
    },
  },
  {
    id: 'magnet-lid',
    label: 'Magnet-closure box',
    params: {
      width: 100,
      depth: 70,
      wallThickness: 2,
      floorThickness: 2,
      cornerRadius: 6,
      walls: { front: { mode: 'flat', height: 40 }, right: { mode: 'flat', height: 40 }, back: { mode: 'flat', height: 40 }, left: { mode: 'flat', height: 40 } },
      rim: { style: 'rounded', size: 0.8, clearance: 0.2 },
      lid: { mode: 'hinged', thickness: 3, clearance: 0.2, pinDiameter: 1.75, pinClearance: 0.25, knuckles: 3, latch: { mode: 'none', width: 12, offset: 30, armLength: 10 }, magnet: { mode: 'two', diameter: 6, thickness: 2, clearance: 0.1, offset: 25 } },
    },
  },
  {
    id: 'tray',
    label: 'Low tray',
    params: {
      width: 160,
      depth: 100,
      cornerRadius: 12,
      walls: { front: { mode: 'flat', height: 20 }, right: { mode: 'flat', height: 20 }, back: { mode: 'flat', height: 20 }, left: { mode: 'flat', height: 20 } },
      rim: { style: 'rounded', size: 0.8, clearance: 0.2 },
    },
  },
];
