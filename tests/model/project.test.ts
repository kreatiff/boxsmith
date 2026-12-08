import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import { parseProject, projectFromParams, PROJECT_FORMAT } from '../../src/model/project';

describe('parseProject', () => {
  it('round-trips a project', () => {
    const p = projectFromParams({ ...DEFAULT_PARAMS, width: 90 }, 'Desk');
    expect(parseProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it('wraps bare box params (old .json saves and #p= links) into a one-box project', () => {
    const p = parseProject({ ...DEFAULT_PARAMS, width: 77 })!;
    expect(p.format).toBe(PROJECT_FORMAT);
    expect(p.boxes).toHaveLength(1);
    expect(p.boxes[0].params.width).toBe(77);
  });

  it('wraps a format-1 3MF design.json', () => {
    const p = parseProject({ app: 'boxsmith', format: 1, params: { ...DEFAULT_PARAMS, depth: 55 } })!;
    expect(p.boxes[0].params.depth).toBe(55);
  });

  it('keeps the good boxes when one entry is not an object, and repairs bad fields', () => {
    const p = parseProject({
      name: '',
      boxes: [42, { id: 'a', name: 'Tray', quantity: -3, params: { width: 'wide' } }],
    })!;
    expect(p.name).toBe('Untitled project');
    expect(p.boxes).toHaveLength(1);
    expect(p.boxes[0]).toMatchObject({ id: 'a', name: 'Tray', quantity: 1 });
    expect(p.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
  });

  it('gives each box a unique id', () => {
    const p = parseProject({ boxes: [{ id: 'x', params: {} }, { id: 'x', params: {} }] })!;
    expect(new Set(p.boxes.map((b) => b.id)).size).toBe(2);
  });

  it('returns null for non-objects and for projects without usable boxes', () => {
    expect(parseProject(null)).toBeNull();
    expect(parseProject([1, 2])).toBeNull();
    expect(parseProject({ boxes: [] })).toBeNull();
  });
});
