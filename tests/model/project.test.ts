import { deflateSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import {
  BOX_NAME_MAX,
  MAX_BOXES,
  PROJECT_FORMAT,
  PROJECT_NAME_MAX,
  cutName,
  isBlankProject,
  isNewerFormat,
  parseProject,
  projectFromParams,
  type Project,
} from '../../src/model/project';
import { decodeProject, encodeParams, encodeProject, projectFromHash, projectShareUrl } from '../../src/model/urlState';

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

  it('gives each box a unique id and keeps the first', () => {
    const p = parseProject({ boxes: [{ id: 'x', params: {} }, { id: 'x', params: {} }] })!;
    expect(new Set(p.boxes.map((b) => b.id)).size).toBe(2);
    expect(p.boxes[0].id).toBe('x');
  });

  it('returns null for non-objects and for projects without usable boxes', () => {
    expect(parseProject(null)).toBeNull();
    expect(parseProject([1, 2])).toBeNull();
    expect(parseProject({ boxes: [] })).toBeNull();
  });

  it('keeps a box without params and gives it the defaults', () => {
    const p = parseProject({ boxes: [{ id: 'a' }] })!;
    expect(p.boxes).toHaveLength(1);
    expect(p.boxes[0].params).toEqual(DEFAULT_PARAMS);
  });

  it('replaces invalid or missing ids', () => {
    const p = parseProject({ boxes: [{ id: '../x', params: {} }, { id: 7, params: {} }, { params: {} }] })!;
    expect(p.boxes).toHaveLength(3);
    for (const b of p.boxes) expect(b.id).toMatch(/^[\w-]{1,40}$/);
    expect(new Set(p.boxes.map((b) => b.id)).size).toBe(3);
  });

  it('does not mutate its input', () => {
    const input = { name: 'A', boxes: [{ id: 'x', quantity: 500, params: { width: 'wide' } }, { id: 'x' }] };
    const before = structuredClone(input);
    parseProject(input);
    expect(input).toEqual(before);
  });

  it('caps the number of boxes', () => {
    const boxes = Array.from({ length: 60 }, (_, i) => ({ id: `b${i}`, params: {} }));
    expect(parseProject({ boxes })!.boxes).toHaveLength(MAX_BOXES);
  });

  it('returns null when boxes is not an array', () => {
    expect(parseProject({ boxes: { length: 3 } })).toBeNull();
  });

  it('refuses documents from a newer format instead of stripping them', () => {
    expect(parseProject({ format: PROJECT_FORMAT + 1, boxes: [{ id: 'a', params: {} }] })).toBeNull();
    expect(parseProject({ app: 'boxsmith', format: 3, items: [] })).toBeNull();
  });

  it('cuts long names and trims, falling back only when nothing is left', () => {
    const p = parseProject({
      name: 'x'.repeat(130),
      boxes: [
        { id: 'a', name: '  Tray  ', params: {} },
        { id: 'b', name: '   ', params: {} },
        { id: 'c', name: 'y'.repeat(200), params: {} },
      ],
    })!;
    expect(p.name).toHaveLength(PROJECT_NAME_MAX);
    expect(p.boxes[0].name).toBe('Tray');
    expect(p.boxes[1].name).toBe('Box');
    expect(p.boxes[2].name).toHaveLength(BOX_NAME_MAX);
  });

  it('does not throw on absurdly deep params', () => {
    let o: unknown = {};
    for (let i = 0; i < 100_000; i++) o = { a: o };
    expect(() => parseProject({ boxes: [{ id: 'a', params: o }] })).not.toThrow();
  });

  it('never leaves half an emoji at the end of a cut name', () => {
    const p = parseProject({ name: `${'n'.repeat(119)}😀`, boxes: [{ id: 'a', name: `${'b'.repeat(79)}😀`, params: {} }] })!;
    expect(p.name).toBe('n'.repeat(119));
    expect(p.boxes[0].name).toBe('b'.repeat(79));
  });
});

describe('cutName', () => {
  it('trims and cuts to max UTF-16 units', () => {
    expect(cutName('  Tray  ', 80)).toBe('Tray');
    expect(cutName('abcdef', 3)).toBe('abc');
    expect(cutName('   ', 10)).toBe('');
  });

  it('removes an emoji cut in half at the boundary, whole', () => {
    expect(cutName(`${'a'.repeat(79)}😀`, 80)).toBe('a'.repeat(79));
    expect(cutName('😀😀', 3)).toBe('😀');
    expect(cutName(`${'a'.repeat(78)}😀`, 80)).toBe(`${'a'.repeat(78)}😀`);
  });

  it('trims a space left at the end by the cut', () => {
    expect(cutName('abc def', 4)).toBe('abc');
    expect(cutName('ab 😀', 4)).toBe('ab');
  });

  it('removes control characters and lone surrogates anywhere, which Postgres jsonb rejects or mangles', () => {
    expect(cutName('a\u0000b\uDC00c\uD800d', 80)).toBe('abcd');
    expect(cutName('\u0007Tray\u007F\n', 80)).toBe('Tray');
    expect(cutName('😀\uD83D', 80)).toBe('😀');
    expect(cutName('\uDE00😀', 80)).toBe('😀');
    // Removed before cutting, so they do not use up the length.
    expect(cutName(`${'\u0000'.repeat(10)}${'a'.repeat(80)}`, 80)).toBe('a'.repeat(80));
  });

  it('makes a name of only control characters fall back to the default', () => {
    expect(parseProject({ name: '\u0000\u0001', boxes: [{ id: 'a', name: '\uD800', params: {} }] })).toMatchObject({
      name: 'Untitled project',
      boxes: [{ name: 'Box' }],
    });
  });
});

describe('isNewerFormat', () => {
  it('is true only for an object with a numeric format above PROJECT_FORMAT', () => {
    expect(isNewerFormat({ format: PROJECT_FORMAT + 1 })).toBe(true);
    expect(isNewerFormat({ format: PROJECT_FORMAT })).toBe(false);
    expect(isNewerFormat({ format: 1 })).toBe(false);
    expect(isNewerFormat({ format: String(PROJECT_FORMAT + 1) })).toBe(false);
    expect(isNewerFormat({})).toBe(false);
    expect(isNewerFormat(null)).toBe(false);
    expect(isNewerFormat([{ format: 99 }])).toBe(false);
    expect(isNewerFormat(99)).toBe(false);
  });
});

describe('project links', () => {
  it('round-trips a three-box project through #P=', () => {
    const p = projectFromParams(DEFAULT_PARAMS, 'Shelf');
    p.boxes.push({ ...p.boxes[0], id: 'b2', name: 'Box 2' }, { ...p.boxes[0], id: 'b3', name: 'Box 3' });
    expect(projectFromHash(`#P=${encodeProject(p)}`)).toEqual(p);
  });

  it('fits three boxes in less space than one uncompressed single-box link', () => {
    const p = projectFromParams(DEFAULT_PARAMS);
    p.boxes.push({ ...p.boxes[0], id: 'b2' }, { ...p.boxes[0], id: 'b3' });
    expect(encodeProject(p).length).toBeLessThan(encodeParams(DEFAULT_PARAMS).length);
  });

  it('still opens old #p= links as a one-box project', () => {
    const p = projectFromHash(`#p=${encodeParams({ ...DEFAULT_PARAMS, width: 66 })}`)!;
    expect(p.boxes[0].params.width).toBe(66);
  });

  it('returns null for garbage', () => {
    expect(decodeProject('not-deflate')).toBeNull();
    expect(projectFromHash('#nothing')).toBeNull();
  });

  it('refuses over-long input before inflating', () => {
    const p = projectFromParams(DEFAULT_PARAMS);
    expect(decodeProject(encodeProject(p))).not.toBeNull();
    // inflate ignores trailing bytes, so without the length guard this would still decode.
    const bytes = deflateSync(strToU8(JSON.stringify(p)));
    const padded = new Uint8Array(bytes.length + 160_000).fill(0);
    padded.set(bytes);
    const link = btoa(Array.from(padded, (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(link.length).toBeGreaterThan(200_000);
    expect(decodeProject(link)).toBeNull();
  });

  it('refuses output that inflates past the cap', () => {
    const p = projectFromParams(DEFAULT_PARAMS);
    const fat = (n: number) => encodeProject({ ...p, pad: 'x'.repeat(n) } as Project);
    expect(decodeProject(fat(1_900_000))).not.toBeNull();
    expect(decodeProject(fat(2_100_000))).toBeNull();
  });

  it('prefers #P= over #p= when both are present', () => {
    const pA = projectFromParams({ ...DEFAULT_PARAMS, width: 51 }, 'A');
    const hash = `#P=${encodeProject(pA)}&p=${encodeParams({ ...DEFAULT_PARAMS, width: 99 })}`;
    expect(projectFromHash(hash)).toEqual(pA);
  });

  it('builds a share URL that round-trips', () => {
    const p = projectFromParams(DEFAULT_PARAMS, 'Shelf');
    const url = projectShareUrl(p, 'https://x/');
    expect(url.startsWith('https://x/#P=')).toBe(true);
    expect(projectFromHash(new URL(url).hash)).toEqual(p);
  });
});

describe('isBlankProject', () => {
  it('is true only for a project nobody has worked on', () => {
    const blank = projectFromParams(DEFAULT_PARAMS);
    expect(isBlankProject(blank)).toBe(true);
    // The printer is a setting, not work.
    expect(isBlankProject(projectFromParams({ ...DEFAULT_PARAMS, printer: { bedX: 180, bedY: 180, bedZ: 180 } }))).toBe(true);
    // Through the autosave and back: same answer.
    expect(isBlankProject(parseProject(JSON.parse(JSON.stringify(blank)))!)).toBe(true);
    expect(isBlankProject(projectFromParams({ ...DEFAULT_PARAMS, width: DEFAULT_PARAMS.width + 1 }))).toBe(false);
    expect(isBlankProject({ ...blank, name: 'Drawer' })).toBe(false);
    expect(isBlankProject({ ...blank, boxes: [{ ...blank.boxes[0], name: 'Screws' }] })).toBe(false);
    expect(isBlankProject({ ...blank, boxes: [{ ...blank.boxes[0], quantity: 2 }] })).toBe(false);
    expect(isBlankProject({ ...blank, boxes: [...blank.boxes, { ...blank.boxes[0], id: 'x' }] })).toBe(false);
  });
});
