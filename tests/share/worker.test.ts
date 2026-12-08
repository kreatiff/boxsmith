import { describe, expect, it } from 'vitest';
import { handle, safeName, sweep, MAX_BYTES, TTL_MS, type Env } from '../../worker-share/src/index';
import { slicerUrl } from '../../src/export/openInSlicer';

function fakeEnv(): Env & { store: Map<string, { data: ArrayBuffer; meta: Record<string, string> }> } {
  const store = new Map<string, { data: ArrayBuffer; meta: Record<string, string> }>();
  return {
    store,
    ALLOWED_ORIGINS: 'https://app.example',
    BUCKET: {
      async put(k, v, o) { store.set(k, { data: v, meta: o?.customMetadata ?? {} }); },
      async get(k) { const e = store.get(k); return e ? { body: new Blob([e.data]).stream(), customMetadata: e.meta } : null; },
      async head(k) { const e = store.get(k); return e ? { key: k, customMetadata: e.meta } : null; },
      async delete(k) { for (const x of Array.isArray(k) ? k : [k]) store.delete(x); },
      async list() { return { objects: [...store].map(([key, e]) => ({ key, customMetadata: e.meta })), truncated: false }; },
    },
  };
}
const zip = (n = 100) => { const b = new Uint8Array(n); b[0] = 0x50; b[1] = 0x4b; return b; };
const put = (body: BodyInit, origin = 'https://app.example', name = 'box_1.3mf') =>
  new Request(`https://w.example/upload?name=${name}`, { method: 'PUT', body, headers: { origin } });

describe('share worker', () => {
  it('uploads, serves, then expires after 5 minutes', async () => {
    const env = fakeEnv();
    const t0 = 1_000_000;
    const up = await handle(put(zip()), env, t0);
    expect(up.status).toBe(200);
    expect(up.headers.get('access-control-allow-origin')).toBe('https://app.example');
    const { url, expiresAt } = await up.json() as { url: string; expiresAt: number };
    expect(expiresAt).toBe(t0 + TTL_MS);
    expect(url).toMatch(/^https:\/\/w\.example\/f\/[0-9a-f]{32}\/box_1\.3mf$/);

    const ok = await handle(new Request(url), env, t0 + TTL_MS - 1);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-disposition')).toContain('box_1.3mf');
    expect((await ok.arrayBuffer()).byteLength).toBe(100);

    expect((await handle(new Request(url), env, t0 + TTL_MS)).status).toBe(404);
    expect(env.store.size).toBe(0);
  });

  it('rejects other origins, oversize, and non-zip bodies', async () => {
    const env = fakeEnv();
    expect((await handle(put(zip(), 'https://evil.example'), env)).status).toBe(403);
    expect((await handle(put(zip(MAX_BYTES + 1)), env)).status).toBe(413);
    expect((await handle(put(new Uint8Array(10)), env)).status).toBe(415);
    expect(env.store.size).toBe(0);
  });

  it('answers CORS preflight and sweeps expired files', async () => {
    const env = fakeEnv();
    const pre = await handle(new Request('https://w.example/upload', { method: 'OPTIONS', headers: { origin: 'https://app.example' } }), env);
    expect(pre.status).toBe(204);
    env.store.set('a', { data: new ArrayBuffer(1), meta: { expires: '10' } });
    env.store.set('b', { data: new ArrayBuffer(1), meta: { expires: '9999' } });
    expect(await sweep(env, 100)).toBe(1);
    expect([...env.store.keys()]).toEqual(['b']);
  });

  it('sanitises names and builds the slicer URL', () => {
    expect(safeName('../../x y.3mf')).toBe('x_y.3mf');
    expect(safeName(null)).toBe('box.3mf');
    expect(slicerUrl('bambustudio', 'https://w.example/f/ab/box.3mf')).toBe('bambustudio://open?file=https%3A%2F%2Fw.example%2Ff%2Fab%2Fbox.3mf');
  });
});
