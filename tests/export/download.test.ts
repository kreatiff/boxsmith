import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import { exportFilename, projectFilename, safeFilename } from '../../src/export/download';

describe('download filenames', () => {
  it('sanitizes unsafe characters and falls back when nothing usable remains', () => {
    expect(safeFilename('Desk / Tray: #1 *?', 'project')).toBe('Desk_Tray_#1');
    expect(safeFilename('   ...///   ', 'project')).toBe('project');
  });

  it('builds .boxsmith.json filenames for projects', () => {
    expect(projectFilename('Workshop Drawer')).toBe('Workshop_Drawer.boxsmith.json');
    expect(projectFilename('///')).toBe('project.boxsmith.json');
  });

  it('keeps box_ prefix when boxName is omitted and uses sanitized boxName when provided', () => {
    expect(exportFilename(DEFAULT_PARAMS, 'stl')).toMatch(/^box_\d+x\d+_h\d+\.stl$/);
    expect(exportFilename(DEFAULT_PARAMS, '3mf', 'Screw Tray / M3')).toMatch(/^Screw_Tray_M3_\d+x\d+_h\d+\.3mf$/);
  });
});
