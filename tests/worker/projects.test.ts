import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProject } from '../../src/model/project';
import type { WorkerEnv } from '../../worker/env';
import { MAX_BODY_BYTES } from '../../worker/projects';
import { RATE_LIMIT } from '../../worker/auth';
import type { D1Shim } from './d1';
import { call, captureConsole, LOCAL, makeEnv, PASSWORD, signUp } from './harness';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sampleDoc = {
  app: 'boxsmith',
  format: 2,
  name: 'Bits and bobs',
  boxes: [
    { id: 'b1', name: 'Screws', quantity: 2, params: {} },
    { id: 'b2', name: 'Lid', quantity: 1 },
  ],
};

type Row = { id: string; owner_id: string; name: string; doc: string; box_count: number; revision: number; share_id: string | null };

let env: WorkerEnv;
let d1: D1Shim;
let alice: { cookie: string; userId: string };
let bob: { cookie: string; userId: string };

const rowOf = (id: string) => d1.sqlite.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
const countFor = (ownerId: string) =>
  (d1.sqlite.prepare('SELECT count(*) AS n FROM projects WHERE owner_id = ?').get(ownerId) as { n: number }).n;

async function create(cookie: string, doc: unknown = sampleDoc): Promise<{ id: string; revision: number }> {
  const res = await call(env, '/api/projects', { body: { doc }, cookie });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; revision: number };
}

beforeEach(async () => {
  captureConsole();
  ({ env, d1 } = makeEnv());
  alice = await signUp(env, 'alice@example.test', '198.51.100.1');
  bob = await signUp(env, 'bob@example.test', '198.51.100.2');
});

afterEach(() => {
  vi.restoreAllMocks();
  d1.close();
});

describe('authentication', () => {
  it('returns 401 on every owner route without a valid session', async () => {
    const { id } = await create(alice.cookie);
    for (const cookie of [undefined, '__Secure-better-auth.session_token=forged.signature']) {
      const responses = await Promise.all([
        call(env, '/api/projects', { cookie }),
        call(env, `/api/projects/${id}`, { cookie }),
        call(env, '/api/projects', { body: { doc: sampleDoc }, cookie }),
        call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc: sampleDoc, revision: 1 }, cookie }),
        call(env, `/api/projects/${id}`, { method: 'DELETE', cookie }),
        call(env, `/api/projects/${id}/share`, { body: { on: true }, cookie }),
      ]);
      for (const res of responses) {
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ code: 'UNAUTHORIZED', message: expect.any(String) });
      }
    }
    expect(rowOf(id)).toMatchObject({ revision: 1, share_id: null });
  });

  it('returns 503 on owner routes when auth is not configured, while shared reads keep working', async () => {
    const { id } = await create(alice.cookie);
    const share = await call(env, `/api/projects/${id}/share`, { body: { on: true }, cookie: alice.cookie });
    const { shareId } = (await share.json()) as { shareId: string };

    const noAuth = { ...env, BETTER_AUTH_SECRET: undefined };
    const res = await call(noAuth, '/api/projects', { cookie: alice.cookie });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' });
    expect((await call(noAuth, `/api/shared/${shareId}`)).status).toBe(200);
  });

  it('checks the session with plain reads: no schema introspection, no rate-limit write', async () => {
    const sqlSince = async (p: Promise<Response>) => {
      const start = d1.queries.length;
      const res = await p;
      return { status: res.status, sql: d1.queries.slice(start) };
    };

    // No session cookie: answered without touching D1.
    expect(await sqlSince(call(env, '/api/projects'))).toEqual({ status: 401, sql: [] });

    const list = await sqlSince(call(env, '/api/projects', { cookie: alice.cookie }));
    expect(list.status).toBe(200);
    expect(list.sql, list.sql.join(' | ')).toHaveLength(3); // session, user, projects
    expect(list.sql.join(' | ')).not.toMatch(/sqlite_master|pragma_table_info|rateLimit/i);

    const session = await sqlSince(call(env, '/api/auth/get-session', { cookie: alice.cookie }));
    expect(session.status).toBe(200);
    expect(session.sql, session.sql.join(' | ')).toHaveLength(2); // session, user
    expect(session.sql.join(' | ')).not.toMatch(/sqlite_master|pragma_table_info|rateLimit/i);
    expect(RATE_LIMIT.customRules['/get-session']).toBe(false);
  });

  it('never refreshes the session from a project route', async () => {
    const DAY = 86_400_000;
    // Five days left of seven: past Better Auth's one-day update age, so a refreshing read would extend it.
    const aged = { expiresAt: new Date(Date.now() + 5 * DAY).toISOString(), updatedAt: new Date(Date.now() - 2 * DAY).toISOString() };
    const sessionRow = () =>
      d1.sqlite.prepare('SELECT expiresAt, updatedAt FROM session WHERE userId = ?').get(alice.userId) as typeof aged;
    d1.sqlite.prepare('UPDATE session SET expiresAt = ?, updatedAt = ? WHERE userId = ?').run(aged.expiresAt, aged.updatedAt, alice.userId);

    const { id } = await create(alice.cookie);
    for (const res of [
      await call(env, '/api/projects', { cookie: alice.cookie }),
      await call(env, `/api/projects/${id}`, { cookie: alice.cookie }),
      await call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc: sampleDoc, revision: 1 }, cookie: alice.cookie }),
    ]) {
      expect(res.status).toBe(200);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    expect(sessionRow()).toEqual(aged);

    // Control: the session endpoint itself does refresh an aged session.
    const refreshed = await call(env, '/api/auth/get-session', { cookie: alice.cookie });
    expect(refreshed.status).toBe(200);
    expect(Date.parse(sessionRow().expiresAt)).toBeGreaterThan(Date.parse(aged.expiresAt) + DAY);
  });
});

describe('create, list and load', () => {
  it('round-trips a project, storing the parsed doc and taking the name from it', async () => {
    const res = await call(env, '/api/projects', { body: { doc: sampleDoc, name: 'Ignored' }, cookie: alice.cookie });
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const created = (await res.json()) as { id: string; revision: number; updatedAt: string };
    expect(created).toEqual({ id: expect.stringMatching(UUID_RE), revision: 1, updatedAt: expect.any(String) });

    const row = rowOf(created.id)!;
    expect(row).toMatchObject({ owner_id: alice.userId, name: 'Bits and bobs', box_count: 2, revision: 1, share_id: null });
    expect(row.doc).toBe(JSON.stringify(parseProject(sampleDoc)));

    const list = await call(env, '/api/projects', { cookie: alice.cookie });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({
      projects: [
        {
          id: created.id,
          name: 'Bits and bobs',
          boxCount: 2,
          updatedAt: created.updatedAt,
          shareId: null,
          firstBoxParams: parseProject(sampleDoc)!.boxes[0].params,
        },
      ],
    });

    const load = await call(env, `/api/projects/${created.id}`, { cookie: alice.cookie });
    expect(load.status).toBe(200);
    expect(await load.json()).toEqual({
      id: created.id,
      name: 'Bits and bobs',
      doc: parseProject(sampleDoc),
      revision: 1,
      shareId: null,
      updatedAt: created.updatedAt,
    });
  });

  it('repairs untrusted docs before storing them', async () => {
    const messy = {
      ...sampleDoc,
      name: `  ${'n'.repeat(200)}  `,
      ownerId: 'someone-else',
      boxes: [...sampleDoc.boxes, 'junk', { id: 'b1', quantity: 1e9, extra: '<script>' }],
    };
    const { id } = await create(alice.cookie, messy);
    const row = rowOf(id)!;
    const stored = JSON.parse(row.doc);
    // The duplicate box id is replaced with a random one, so compare without ids.
    const withoutIds = (p: { boxes: { id: string }[] }) => ({ ...p, boxes: p.boxes.map(({ id: _id, ...b }) => b) });
    expect(withoutIds(stored)).toEqual(withoutIds(parseProject(messy)!));
    expect(row.name).toHaveLength(120);
    expect(row.box_count).toBe(3);
    expect(row.doc).not.toContain('ownerId');
    expect(row.doc).not.toContain('<script>');
    expect(new Set(stored.boxes.map((b: { id: string }) => b.id)).size).toBe(3);
  });

  it('lists only the caller’s projects, most recently updated first', async () => {
    const first = await create(alice.cookie);
    const second = await create(alice.cookie, { ...sampleDoc, name: 'Second' });
    await create(bob.cookie, { ...sampleDoc, name: 'Bob only' });
    d1.sqlite.prepare("UPDATE projects SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(first.id);
    d1.sqlite.prepare("UPDATE projects SET updated_at = '2026-02-01T00:00:00.000Z' WHERE id = ?").run(second.id);

    const names = async () =>
      ((await (await call(env, '/api/projects', { cookie: alice.cookie })).json()) as { projects: { name: string }[] }).projects.map(
        (p) => p.name,
      );
    expect(await names()).toEqual(['Second', 'Bits and bobs']);

    const put = await call(env, `/api/projects/${first.id}`, {
      method: 'PUT',
      body: { doc: { ...sampleDoc, name: 'First, edited' }, revision: 1 },
      cookie: alice.cookie,
    });
    expect(put.status).toBe(200);
    expect(await names()).toEqual(['First, edited', 'Second']);
  });
});

describe('revisions', () => {
  it('accepts a save on the current revision and rejects a stale one with 409', async () => {
    const { id } = await create(alice.cookie);
    const save = (revision: unknown, name: string) =>
      call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc: { ...sampleDoc, name }, revision }, cookie: alice.cookie });

    const ok = await save(1, 'Tab one');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ revision: 2, updatedAt: expect.any(String) });

    const stale = await save(1, 'Tab two');
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ code: 'CONFLICT', message: expect.any(String), revision: 2 });
    expect(rowOf(id)).toMatchObject({ name: 'Tab one', revision: 2 });

    const next = await save(2, 'Tab two, reloaded');
    expect(await next.json()).toMatchObject({ revision: 3 });
    expect(rowOf(id)).toMatchObject({ name: 'Tab two, reloaded', revision: 3 });

    for (const bad of [undefined, '3', 0, -1, 2.5, null]) {
      const res = await save(bad, 'x');
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect(rowOf(id)).toMatchObject({ revision: 3 });
  });
});

describe('owner isolation', () => {
  it('treats another user’s project as missing and leaves it untouched', async () => {
    const { id } = await create(alice.cookie);
    const before = rowOf(id);

    const responses = [
      await call(env, `/api/projects/${id}`, { cookie: bob.cookie }),
      await call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc: sampleDoc, revision: 1 }, cookie: bob.cookie }),
      await call(env, `/api/projects/${id}`, { method: 'DELETE', cookie: bob.cookie }),
      await call(env, `/api/projects/${id}/share`, { body: { on: true }, cookie: bob.cookie }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(rowOf(id)).toEqual(before);
    expect(await (await call(env, '/api/projects', { cookie: bob.cookie })).json()).toEqual({ projects: [] });
  });

  it('returns 404 for project ids that are not UUIDs without querying projects', async () => {
    const before = d1.queries.length;
    for (const path of ['/api/projects/abc', '/api/projects/1%20OR%201=1', `/api/projects/${'A'.repeat(36)}`, '/api/shared/xyz']) {
      const res = await call(env, path, { cookie: alice.cookie });
      expect(res.status).toBe(404);
    }
    const res = await call(env, `/api/projects/${crypto.randomUUID()}/history`, { cookie: alice.cookie });
    expect(res.status).toBe(404);
    expect(d1.queries.slice(before)).toEqual([]);
  });

  it('returns 405 for unsupported methods', async () => {
    const res = await call(env, '/api/projects', { method: 'PATCH', cookie: alice.cookie, body: {} });
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, POST');
  });
});

describe('request validation', () => {
  it('rejects docs parseProject cannot use with 400 INVALID_PROJECT', async () => {
    const { id } = await create(alice.cookie);
    const invalid = [undefined, 'junk', 42, [], { boxes: [] }, { boxes: ['junk'] }, { ...sampleDoc, format: 99 }];
    for (const doc of invalid) {
      const post = await call(env, '/api/projects', { body: { doc }, cookie: alice.cookie });
      expect(post.status).toBe(400);
      expect(await post.json()).toMatchObject({ code: 'INVALID_PROJECT' });
      const put = await call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc, revision: 1 }, cookie: alice.cookie });
      expect(put.status).toBe(400);
    }
    expect(countFor(alice.userId)).toBe(1);
    expect(rowOf(id)).toMatchObject({ revision: 1 });
  });

  it('requires doc to be an object with a boxes array, even where parseProject would repair it', async () => {
    const { id } = await create(alice.cookie);
    const before = rowOf(id);
    // parseProject turns the first three into a default one-box project (legacy formats, file import).
    const notCurrent = [{}, { format: 1, params: {} }, { name: 'Just a name' }, { ...sampleDoc, boxes: 'x' }, { ...sampleDoc, boxes: {} }];
    for (const doc of notCurrent) {
      const post = await call(env, '/api/projects', { body: { doc }, cookie: alice.cookie });
      expect(post.status).toBe(400);
      expect(await post.json()).toMatchObject({ code: 'INVALID_PROJECT' });
      const put = await call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc, revision: 1 }, cookie: alice.cookie });
      expect(put.status).toBe(400);
      expect(await put.json()).toMatchObject({ code: 'INVALID_PROJECT' });
    }
    expect(parseProject({})).not.toBeNull();
    expect(countFor(alice.userId)).toBe(1);
    expect(rowOf(id)).toEqual(before);
  });

  it('returns 413 when the parsed doc reaches 256 KiB, even though the request body fits', async () => {
    const { id } = await create(alice.cookie);
    const before = rowOf(id);
    const removed = Array.from({ length: 370 }, () => ['x', 19, 20]);
    const doc = {
      ...sampleDoc,
      boxes: Array.from({ length: 50 }, (_, i) => ({ id: `b${i}`, name: `Box ${i}`, quantity: 1, params: { dividers: { removed } } })),
    };
    const text = JSON.stringify({ doc });
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(MAX_BODY_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(parseProject(doc))).byteLength).toBeGreaterThanOrEqual(262_144);

    const post = await call(env, '/api/projects', { text, cookie: alice.cookie });
    expect(post.status).toBe(413);
    expect(await post.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    const put = await call(env, `/api/projects/${id}`, { method: 'PUT', text: JSON.stringify({ doc, revision: 1 }), cookie: alice.cookie });
    expect(put.status).toBe(413);
    expect(countFor(alice.userId)).toBe(1);
    expect(rowOf(id)).toEqual(before);
  });

  it('rejects malformed JSON bodies with 400', async () => {
    const bad = await call(env, '/api/projects', { text: '{"doc":', cookie: alice.cookie });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'INVALID_JSON' });
    const array = await call(env, '/api/projects', { text: '[]', cookie: alice.cookie });
    expect(await array.json()).toMatchObject({ code: 'INVALID_REQUEST' });
    const share = await call(env, `/api/projects/${(await create(alice.cookie)).id}/share`, { body: { on: 'yes' }, cookie: alice.cookie });
    expect(share.status).toBe(400);
  });

  it('rejects bodies over 300 KB with 413, by Content-Length and by the bytes actually sent', async () => {
    const { id } = await create(alice.cookie);
    const big = JSON.stringify({ doc: { ...sampleDoc, padding: 'x'.repeat(MAX_BODY_BYTES) } });
    expect(big.length).toBeGreaterThan(MAX_BODY_BYTES);

    const post = await call(env, '/api/projects', { text: big, cookie: alice.cookie });
    expect(post.status).toBe(413);
    expect(await post.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    const put = await call(env, `/api/projects/${id}`, { method: 'PUT', text: big, cookie: alice.cookie });
    expect(put.status).toBe(413);

    const declared = await call(env, '/api/projects', {
      body: { doc: sampleDoc },
      cookie: alice.cookie,
      headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
    });
    expect(declared.status).toBe(413);
    expect(countFor(alice.userId)).toBe(1);
  });

  it('requires a trusted Origin on POST, PUT and DELETE', async () => {
    const { id } = await create(alice.cookie);
    const before = rowOf(id);
    for (const origin of [null, 'null', 'https://evil.example', 'http://localhost:5173']) {
      const responses = [
        await call(env, '/api/projects', { body: { doc: sampleDoc }, cookie: alice.cookie, origin }),
        await call(env, `/api/projects/${id}`, { method: 'PUT', body: { doc: sampleDoc, revision: 1 }, cookie: alice.cookie, origin }),
        await call(env, `/api/projects/${id}`, { method: 'DELETE', cookie: alice.cookie, origin }),
        await call(env, `/api/projects/${id}/share`, { body: { on: true }, cookie: alice.cookie, origin }),
      ];
      for (const res of responses) {
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: 'INVALID_ORIGIN' });
      }
    }
    expect(rowOf(id)).toEqual(before);
    expect(countFor(alice.userId)).toBe(1);
  });

  it('accepts the Vite dev origin under wrangler dev', async () => {
    // Signed up on http://127.0.0.1:8787, so the session cookie has no __Secure- prefix.
    const res = await call(env, '/api/auth/sign-up/email', {
      base: LOCAL,
      body: { email: 'local@example.test', password: PASSWORD, name: 'local' },
      origin: 'http://localhost:5173',
      ip: '198.51.100.3',
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const post = await call(env, '/api/projects', { base: LOCAL, body: { doc: sampleDoc }, cookie, origin: 'http://localhost:5173' });
    expect(post.status).toBe(201);
  });
});

describe('limits and account deletion', () => {
  it('returns 409 PROJECT_LIMIT once an account has 500 projects', async () => {
    const insert = d1.sqlite.prepare('INSERT INTO projects (id, owner_id, doc) VALUES (?, ?, ?)');
    const doc = JSON.stringify(parseProject(sampleDoc));
    for (let i = 0; i < 500; i++) insert.run(crypto.randomUUID(), alice.userId, doc);

    const res = await call(env, '/api/projects', { body: { doc: sampleDoc }, cookie: alice.cookie });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'PROJECT_LIMIT', message: expect.stringContaining('500 projects') });
    expect(countFor(alice.userId)).toBe(500);

    // Other accounts are unaffected.
    expect((await call(env, '/api/projects', { body: { doc: sampleDoc }, cookie: bob.cookie })).status).toBe(201);
  });

  it('deletes a user’s projects when Better Auth deletes the user', async () => {
    await create(alice.cookie);
    await create(alice.cookie);
    const { id: bobsId } = await create(bob.cookie);

    const res = await call(env, '/api/auth/delete-user', { body: { password: PASSWORD }, cookie: alice.cookie });
    expect(res.status).toBe(200);
    expect(d1.sqlite.prepare('SELECT count(*) AS n FROM user WHERE id = ?').get(alice.userId)).toEqual({ n: 0 });
    expect(countFor(alice.userId)).toBe(0);
    expect(rowOf(bobsId)).toBeDefined();
  });
});

describe('sharing', () => {
  it('shares read-only to anyone, and stops when sharing is turned off', async () => {
    const { id } = await create(alice.cookie);
    const share = (on: boolean) => call(env, `/api/projects/${id}/share`, { body: { on }, cookie: alice.cookie });

    const on = await share(true);
    expect(on.status).toBe(200);
    const { shareId } = (await on.json()) as { shareId: string };
    expect(shareId).toMatch(UUID_RE);
    expect(shareId).not.toBe(id);
    expect(rowOf(id)).toMatchObject({ share_id: shareId, revision: 1 });
    // Turning it on again keeps the same link.
    expect(await (await share(true)).json()).toEqual({ shareId });

    const list = (await (await call(env, '/api/projects', { cookie: alice.cookie })).json()) as { projects: { shareId: string }[] };
    expect(list.projects[0].shareId).toBe(shareId);

    const anon = await call(env, `/api/shared/${shareId}`);
    expect(anon.status).toBe(200);
    const body = (await anon.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['doc', 'name', 'updatedAt']);
    expect(body).toEqual({ name: 'Bits and bobs', doc: parseProject(sampleDoc), updatedAt: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain(alice.userId);
    expect(JSON.stringify(body)).not.toContain(id);

    expect((await call(env, `/api/shared/${shareId}`, { method: 'POST', body: {} })).status).toBe(405);

    const off = await share(false);
    expect(await off.json()).toEqual({ shareId: null });
    const gone = await call(env, `/api/shared/${shareId}`);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({ code: 'NOT_FOUND' });

    const again = (await (await share(true)).json()) as { shareId: string };
    expect(again.shareId).not.toBe(shareId);
    expect((await call(env, `/api/shared/${shareId}`)).status).toBe(404);
    expect((await call(env, `/api/shared/${again.shareId}`)).status).toBe(200);
  });

  it('returns 404 for share ids that do not exist', async () => {
    expect((await call(env, `/api/shared/${crypto.randomUUID()}`)).status).toBe(404);
  });
});

describe('deleting projects', () => {
  it('deletes the caller’s project and then reports it missing', async () => {
    const { id } = await create(alice.cookie);
    const del = await call(env, `/api/projects/${id}`, { method: 'DELETE', cookie: alice.cookie });
    expect(del.status).toBe(204);
    expect(rowOf(id)).toBeUndefined();
    expect((await call(env, `/api/projects/${id}`, { method: 'DELETE', cookie: alice.cookie })).status).toBe(404);
    expect((await call(env, `/api/projects/${id}`, { cookie: alice.cookie })).status).toBe(404);
  });
});

describe('unexpected errors', () => {
  it('returns 500 JSON without logging the doc', async () => {
    const { lines } = captureConsole();
    d1.sqlite.exec('DROP TABLE projects');
    const res = await call(env, '/api/projects', { body: { doc: { ...sampleDoc, name: 'Secret plans' } }, cookie: alice.cookie });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(lines.join('\n')).toContain('boxsmith:projects-error');
    expect(lines.join('\n')).not.toContain('Secret plans');
  });
});
