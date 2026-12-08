/**
 * Boxsmith share worker: holds a 3MF for a few minutes so a slicer can fetch it
 * from a public URL (slicers cannot read a browser's blob: URLs).
 *
 *   PUT /upload        body = 3MF bytes, ?name=box.3mf  ->  { url, expiresAt }
 *   GET /f/<id>/<name> -> the file, until it expires
 *
 * Expiry is enforced on read (R2 lifecycle rules have a one day minimum) and
 * swept by the cron trigger.
 */

// Minimal structural types so this file typechecks without @cloudflare/workers-types.
interface R2ObjectBody {
  body: ReadableStream;
  customMetadata?: Record<string, string>;
}
interface R2ObjectInfo {
  key: string;
  customMetadata?: Record<string, string>;
}
interface R2Bucket {
  put(key: string, value: ArrayBuffer, opts?: { customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  head(key: string): Promise<R2ObjectInfo | null>;
  delete(keys: string | string[]): Promise<void>;
  list(opts?: { cursor?: string; include?: string[] }): Promise<{ objects: R2ObjectInfo[]; truncated: boolean; cursor?: string }>;
}
export interface Env {
  BUCKET: R2Bucket;
  /** Comma separated list of origins allowed to upload, e.g. "https://boxsmith.example.com". */
  ALLOWED_ORIGINS: string;
}

export const TTL_MS = 5 * 60 * 1000;
export const MAX_BYTES = 5 * 1024 * 1024;

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function corsFor(req: Request, env: Env): Record<string, string> | null {
  const origin = req.headers.get('origin');
  if (!origin) return null;
  const allowed = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'PUT, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'origin',
  };
}

export function safeName(raw: string | null): string {
  const base = (raw ?? '').replace(/\.3mf$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 80);
  return `${base || 'box'}.3mf`;
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function handle(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(req.url);

  if (url.pathname === '/upload') {
    const cors = corsFor(req, env);
    if (!cors) return json({ error: 'origin not allowed' }, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'PUT') return json({ error: 'method not allowed' }, 405, cors);

    const declared = Number(req.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) return json({ error: 'file too large' }, 413, cors);
    const data = await req.arrayBuffer();
    if (data.byteLength === 0 || data.byteLength > MAX_BYTES) return json({ error: 'file too large or empty' }, 413, cors);
    const magic = new Uint8Array(data, 0, 2);
    if (magic[0] !== 0x50 || magic[1] !== 0x4b) return json({ error: 'not a 3MF (zip) file' }, 415, cors);

    const id = randomId();
    const name = safeName(url.searchParams.get('name'));
    const expiresAt = now + TTL_MS;
    await env.BUCKET.put(id, data, { customMetadata: { expires: String(expiresAt), name } });
    return json({ url: `${url.origin}/f/${id}/${name}`, expiresAt }, 200, cors);
  }

  const m = /^\/f\/([0-9a-f]{32})\/([^/]+)$/.exec(url.pathname);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    const obj = await env.BUCKET.get(m[1]);
    const expires = Number(obj?.customMetadata?.expires ?? 0);
    if (!obj || expires <= now) {
      if (obj) await env.BUCKET.delete(m[1]);
      return new Response('Not found', { status: 404 });
    }
    return new Response(req.method === 'HEAD' ? null : obj.body, {
      headers: {
        'content-type': 'model/3mf',
        'content-disposition': `attachment; filename="${safeName(m[2])}"`,
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      },
    });
  }

  return new Response('Not found', { status: 404 });
}

export async function sweep(env: Env, now = Date.now()): Promise<number> {
  let removed = 0;
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor, include: ['customMetadata'] });
    const dead = page.objects.filter((o) => Number(o.customMetadata?.expires ?? 0) <= now).map((o) => o.key);
    if (dead.length) await env.BUCKET.delete(dead);
    removed += dead.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return removed;
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
  scheduled: async (_event: unknown, env: Env) => {
    await sweep(env);
  },
};
