import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildProjectsZip } from '../../src/cloud/exportAll';
import { projectFromParams } from '../../src/model/project';
import { DEFAULT_PARAMS } from '../../src/model/schema';

describe('buildProjectsZip', () => {
  it('packages projects into deduplicated .boxsmith.json files that round-trip via unzipSync', () => {
    const p1 = { ...projectFromParams(DEFAULT_PARAMS, 'Desk'), id: 'p1' };
    const p2 = { ...projectFromParams({ ...DEFAULT_PARAMS, width: 140 }, 'Desk'), id: 'p2' };
    const p3 = { ...projectFromParams({ ...DEFAULT_PARAMS, depth: 90 }, 'Workshop Bin'), id: 'p3' };

    const zipBytes = buildProjectsZip([p1, p2, p3]);
    const files = unzipSync(zipBytes);
    expect(Object.keys(files).sort()).toEqual(['Desk.boxsmith.json', 'Desk_2.boxsmith.json', 'Workshop_Bin.boxsmith.json']);

    expect(JSON.parse(strFromU8(files['Desk.boxsmith.json']))).toEqual(p1);
    expect(JSON.parse(strFromU8(files['Desk_2.boxsmith.json']))).toEqual(p2);
    expect(JSON.parse(strFromU8(files['Workshop_Bin.boxsmith.json']))).toEqual(p3);
  });
});
