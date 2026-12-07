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
