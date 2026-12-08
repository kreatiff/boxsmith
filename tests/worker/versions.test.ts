import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import type { WorkerEnv } from '../../worker/env';
import type { D1Shim } from './d1';
import { call, captureConsole, makeEnv, signUp } from './harness';

const sampleDoc = {
  app: 'boxsmith',
  format: 2,
  name: 'Versioned tray',
  boxes: [{ id: 'box-1', name: 'Main', quantity: 1, params: DEFAULT_PARAMS }],
};

let env: WorkerEnv;
let d1: D1Shim;
let alice: { cookie: string; userId: string };
let bob: { cookie: string; userId: string };

async function createProject(cookie: string): Promise<string> {
  const res = await call(env, '/api/projects', { body: { doc: sampleDoc }, cookie });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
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

describe('box versions worker routes', () => {
  it('enforces authentication, trusted Origin on state changes, and owner isolation', async () => {
    const pid = await createProject(alice.cookie);

    expect((await call(env, `/api/projects/${pid}/boxes/box-1/versions`)).status).toBe(401);

    const badOrigin = await call(env, `/api/projects/${pid}/boxes/box-1/versions`, {
      cookie: alice.cookie,
      origin: 'https://evil.example',
      body: { kind: 'auto', label: null, params: DEFAULT_PARAMS },
    });
    expect(badOrigin.status).toBe(403);

    const created = await call(env, `/api/projects/${pid}/boxes/box-1/versions`, {
      cookie: alice.cookie,
      body: { kind: 'named', label: 'v1', params: DEFAULT_PARAMS },
    });
    expect(created.status).toBe(201);
    const { version } = (await created.json()) as { version: { id: string } };

    // Bob receives 404 on every route targeting Alice's project.
    expect((await call(env, `/api/projects/${pid}/boxes/box-1/versions`, { cookie: bob.cookie })).status).toBe(404);
    expect(
      (
        await call(env, `/api/projects/${pid}/versions/${version.id}`, {
          method: 'PATCH',
          cookie: bob.cookie,
          body: { label: 'Hijack' },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(env, `/api/projects/${pid}/versions`, {
          method: 'DELETE',
          cookie: bob.cookie,
          body: { ids: [version.id] },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(env, `/api/projects/${pid}/boxes/box-1/versions`, {
          method: 'DELETE',
          cookie: bob.cookie,
        })
      ).status,
    ).toBe(404);
  });

  it('supports create, list newest-first, label-only PATCH, batch delete, box delete, and cascade delete', async () => {
    const pid = await createProject(alice.cookie);

    const r1 = await call(env, `/api/projects/${pid}/boxes/box-1/versions`, {
      cookie: alice.cookie,
      body: { kind: 'auto', label: null, params: DEFAULT_PARAMS },
    });
    expect(r1.status).toBe(201);
    const v1 = ((await r1.json()) as { version: { id: string } }).version;

    const r2 = await call(env, `/api/projects/${pid}/boxes/box-1/versions`, {
      cookie: alice.cookie,
      body: { kind: 'named', label: 'With latch', params: { ...DEFAULT_PARAMS, width: 150 } },
    });
    expect(r2.status).toBe(201);
    const v2 = ((await r2.json()) as { version: { id: string; label: string } }).version;

    const listRes = await call(env, `/api/projects/${pid}/boxes/box-1/versions`, { cookie: alice.cookie });
    expect(listRes.status).toBe(200);
    const listed = ((await listRes.json()) as { versions: { id: string; label: string | null }[] }).versions;
    expect(listed.map((v) => v.id)).toEqual([v2.id, v1.id]);

    // PATCH rejects any non-label update field.
    const badPatch = await call(env, `/api/projects/${pid}/versions/${v2.id}`, {
      method: 'PATCH',
      cookie: alice.cookie,
      body: { label: 'Renamed', params: DEFAULT_PARAMS },
    });
    expect(badPatch.status).toBe(400);

    const goodPatch = await call(env, `/api/projects/${pid}/versions/${v2.id}`, {
      method: 'PATCH',
      cookie: alice.cookie,
      body: { label: 'Latched lid' },
    });
    expect(goodPatch.status).toBe(200);
    expect(await goodPatch.json()).toEqual({ id: v2.id, label: 'Latched lid' });

    const delIds = await call(env, `/api/projects/${pid}/versions`, {
      method: 'DELETE',
      cookie: alice.cookie,
      body: { ids: [v1.id] },
    });
    expect(delIds.status).toBe(204);

    // Sharing never leaks versions.
    const shareRes = await call(env, `/api/projects/${pid}/share`, { cookie: alice.cookie, body: { on: true } });
    const { shareId } = (await shareRes.json()) as { shareId: string };
    const sharedRes = await call(env, `/api/shared/${shareId}`);
    const sharedBody = (await sharedRes.json()) as Record<string, unknown>;
    expect(sharedBody).not.toHaveProperty('versions');

    // Deleting the project cascades and removes box_versions rows.
    expect((await call(env, `/api/projects/${pid}`, { method: 'DELETE', cookie: alice.cookie })).status).toBe(204);
    const remaining = d1.sqlite.prepare('SELECT count(*) AS n FROM box_versions WHERE project_id = ?').get(pid) as { n: number };
    expect(remaining.n).toBe(0);
  });

  it('enforces caps (100 named -> 409, newest 200 auto/restore kept) and supports bulk upload', async () => {
    const pid = await createProject(alice.cookie);

    // Bulk upload 100 named versions -> succeeds, 101st named via POST returns 409.
    const namedBatch = Array.from({ length: 100 }, (_, i) => ({
      boxId: 'box-1',
      kind: 'named',
      label: `Named ${i + 1}`,
      params: { ...DEFAULT_PARAMS, width: 100 + i },
    }));
    const bulkNamed = await call(env, `/api/projects/${pid}/versions/bulk`, {
      cookie: alice.cookie,
      body: { versions: namedBatch },
    });
    expect(bulkNamed.status).toBe(201);
    expect(await bulkNamed.json()).toEqual({ inserted: 100 });

    const overNamed = await call(env, `/api/projects/${pid}/boxes/box-1/versions`, {
      cookie: alice.cookie,
      body: { kind: 'named', label: 'Too many', params: DEFAULT_PARAMS },
    });
    expect(overNamed.status).toBe(409);
    expect(await overNamed.json()).toMatchObject({ code: 'VERSION_LIMIT' });

    // Bulk upload 210 auto versions across 3 chunks -> trimmed to newest 200.
    for (let start = 0; start < 210; start += 100) {
      const chunk = Array.from({ length: Math.min(100, 210 - start) }, (_, j) => ({
        boxId: 'box-2',
        kind: 'auto',
        label: null,
        params: { ...DEFAULT_PARAMS, depth: 50 + start + j },
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, start + j)).toISOString(),
      }));
      const res = await call(env, `/api/projects/${pid}/versions/bulk`, {
        cookie: alice.cookie,
        body: { versions: chunk },
      });
      expect(res.status).toBe(201);
    }

    const box2Count = d1.sqlite
      .prepare("SELECT count(*) AS n FROM box_versions WHERE project_id = ? AND box_id = 'box-2'")
      .get(pid) as { n: number };
    expect(box2Count.n).toBe(200);

    // Delete box-2 versions in one request.
    expect(
      (await call(env, `/api/projects/${pid}/boxes/box-2/versions`, { method: 'DELETE', cookie: alice.cookie })).status,
    ).toBe(204);
    const box2After = d1.sqlite
      .prepare("SELECT count(*) AS n FROM box_versions WHERE project_id = ? AND box_id = 'box-2'")
      .get(pid) as { n: number };
    expect(box2After.n).toBe(0);
  });
});
