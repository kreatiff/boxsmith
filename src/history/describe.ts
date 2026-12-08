import { WALL_IDS, type BoxParams, type DividerSet, type WallHeight, type WallId } from '../model/schema';

const fmt = (n: number) => `${+n.toFixed(1)}`;

const WALL_LABELS: Record<WallId, string> = {
  front: 'Front',
  right: 'Right',
  back: 'Back',
  left: 'Left',
};

function uniformFlatHeight(walls: BoxParams['walls']): number | null {
  const first = walls.front;
  if (first.mode !== 'flat') return null;
  for (const id of WALL_IDS) {
    const w = walls[id];
    if (w.mode !== 'flat' || w.height !== first.height) return null;
  }
  return first.height;
}

function formatWall(w: WallHeight): string {
  if (w.mode === 'flat') return `${fmt(w.height)} mm`;
  if (w.mode === 'slope') return `${fmt(w.start)}–${fmt(w.end)} mm`;
  return 'auto';
}

function dividerCount(d: DividerSet): number {
  return d.mode === 'count' ? d.count : d.positions.length;
}

/** Human-readable list of differences from `before` to `after` in a fixed field order. */
export function describeChanges(before: BoxParams, after: BoxParams): string[] {
  const out: string[] = [];

  if (before.dimensionMode !== after.dimensionMode) {
    out.push(`Dimensions ${before.dimensionMode} → ${after.dimensionMode}`);
  }
  if (fmt(before.width) !== fmt(after.width)) {
    out.push(`Width ${fmt(before.width)} → ${fmt(after.width)} mm`);
  }
  if (fmt(before.depth) !== fmt(after.depth)) {
    out.push(`Depth ${fmt(before.depth)} → ${fmt(after.depth)} mm`);
  }
  if (fmt(before.wallThickness) !== fmt(after.wallThickness)) {
    out.push(`Wall ${fmt(before.wallThickness)} → ${fmt(after.wallThickness)} mm`);
  }
  if (fmt(before.floorThickness) !== fmt(after.floorThickness)) {
    out.push(`Floor ${fmt(before.floorThickness)} → ${fmt(after.floorThickness)} mm`);
  }
  if (fmt(before.cornerRadius) !== fmt(after.cornerRadius)) {
    out.push(`Corner radius ${fmt(before.cornerRadius)} → ${fmt(after.cornerRadius)} mm`);
  }
  if (fmt(before.bottomChamfer) !== fmt(after.bottomChamfer)) {
    out.push(`Bottom chamfer ${fmt(before.bottomChamfer)} → ${fmt(after.bottomChamfer)} mm`);
  }

  const bh = uniformFlatHeight(before.walls);
  const ah = uniformFlatHeight(after.walls);
  if (bh !== null && ah !== null) {
    if (fmt(bh) !== fmt(ah)) {
      out.push(`Height ${fmt(bh)} → ${fmt(ah)} mm`);
    }
  } else {
    for (const id of WALL_IDS) {
      const bw = before.walls[id];
      const aw = after.walls[id];
      if (JSON.stringify(bw) === JSON.stringify(aw)) continue;
      if (bw.mode === 'flat' && aw.mode === 'flat') {
        if (fmt(bw.height) !== fmt(aw.height)) {
          out.push(`${WALL_LABELS[id]} ${fmt(bw.height)} → ${fmt(aw.height)} mm`);
        }
      } else {
        out.push(`${WALL_LABELS[id]} ${formatWall(bw)} → ${formatWall(aw)}`);
      }
    }
  }

  if (before.cornerTransition !== after.cornerTransition) {
    out.push(`Corners ${before.cornerTransition} → ${after.cornerTransition}`);
  }

  if (before.rim.style !== after.rim.style) {
    out.push(`Rim ${before.rim.style} → ${after.rim.style}`);
  } else if (fmt(before.rim.size) !== fmt(after.rim.size)) {
    out.push(`Rim size ${fmt(before.rim.size)} → ${fmt(after.rim.size)} mm`);
  } else if (JSON.stringify(before.rim) !== JSON.stringify(after.rim)) {
    out.push(`Rim ${after.rim.style} adjusted`);
  }

  if (before.lid.mode !== after.lid.mode) {
    out.push(`Lid ${before.lid.mode} → ${after.lid.mode}`);
  }
  if (before.lid.latch.mode !== after.lid.latch.mode) {
    out.push(`Latch ${before.lid.latch.mode} → ${after.lid.latch.mode}`);
  }
  if (before.lid.magnet.mode !== after.lid.magnet.mode) {
    out.push(`Magnets ${before.lid.magnet.mode} → ${after.lid.magnet.mode}`);
  }
  if (
    before.lid.mode === after.lid.mode &&
    after.lid.mode !== 'none' &&
    before.lid.latch.mode === after.lid.latch.mode &&
    before.lid.magnet.mode === after.lid.magnet.mode &&
    JSON.stringify(before.lid) !== JSON.stringify(after.lid)
  ) {
    out.push('Lid settings adjusted');
  }

  const bx = dividerCount(before.dividers.x);
  const by = dividerCount(before.dividers.y);
  const ax = dividerCount(after.dividers.x);
  const ay = dividerCount(after.dividers.y);
  if (bx !== ax || by !== ay) {
    out.push(`Dividers ${bx}×${by} → ${ax}×${ay}`);
  } else if (JSON.stringify(before.dividers) !== JSON.stringify(after.dividers)) {
    out.push('Dividers adjusted');
  }

  if (
    before.printer.bedX !== after.printer.bedX ||
    before.printer.bedY !== after.printer.bedY ||
    before.printer.bedZ !== after.printer.bedZ
  ) {
    out.push(
      `Printer ${fmt(before.printer.bedX)}×${fmt(before.printer.bedY)} → ${fmt(after.printer.bedX)}×${fmt(after.printer.bedY)} mm`,
    );
  }

  return out;
}

export function formatChangeSummary(changes: string[], max = 3): string {
  if (changes.length === 0) return '';
  if (changes.length <= max) return changes.join(' · ');
  return `${changes.slice(0, max).join(' · ')} and ${changes.length - max} more`;
}
