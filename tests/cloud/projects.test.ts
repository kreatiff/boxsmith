import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProject, type Project } from '../../src/model/project';

type Repo = typeof import('../../src/cloud/projects');

const fetchMock = vi.fn<typeof fetch>();
let repo: Repo;

const project: Project = parseProject({
  app: 'boxsmith',
  format: 2,
  name: 'Workshop',
  boxes: [{ id: 'b1', name: 'Screws', quantity: 2, params: {} }],
})!;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1)!;
  return { url, init: init!, body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_CLOUD_ENABLED', 'true');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  repo = await import('../../src/cloud/projects');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('saveProject', () => {
  it('PUTs the doc and revision and returns the new revision', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { revision: 4, updatedAt: '2026-12-09T00:00:00.000Z' }));
    expect(await repo.saveProject('p-1', project, 3)).toEqual({ ok: true, revision: 4 });
    const { url, init, body } = lastCall();
    expect(url).toBe('/api/projects/p-1');
    expect(init.method).toBe('PUT');
    expect(init.credentials).toBe('same-origin');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(body).toEqual({ doc: project, revision: 3 });
  });

  it('reports a 409 as a conflict', async () => {
    fetchMock.mockResolvedValueOnce(json(409, { code: 'CONFLICT', message: 'This project was changed somewhere else', revision: 5 }));
    expect(await repo.saveProject('p-1', project, 3)).toEqual({
      ok: false,
      reason: 'conflict',
      message: 'This project was changed somewhere else',
    });
  });

  it('reports a fetch TypeError as offline', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await repo.saveProject('p-1', project, 3)).toEqual({ ok: false, reason: 'offline', message: 'Failed to fetch' });
  });

  it('reports other failures as errors', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { code: 'UNAUTHORIZED', message: 'Sign in to use cloud projects' }));
    expect(await repo.saveProject('p-1', project, 3)).toEqual({
      ok: false,
      reason: 'error',
      message: 'Sign in to use cloud projects',
    });
    fetchMock.mockResolvedValueOnce(new Response('', { status: 502, statusText: 'Bad Gateway' }));
    expect(await repo.saveProject('p-1', project, 3)).toMatchObject({ ok: false, reason: 'error' });
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted', 'AbortError'));
    expect(await repo.saveProject('p-1', project, 3)).toMatchObject({ ok: false, reason: 'error' });
  });
});

describe('loadProject', () => {
  it('runs parseProject on the returned doc', async () => {
    const messy = { ...project, ownerId: 'x', boxes: [...project.boxes, 'junk', { id: 'b2', quantity: 1e6 }] };
    fetchMock.mockResolvedValueOnce(json(200, { id: 'p-1', name: 'Workshop', doc: messy, revision: 2, shareId: null }));
    const loaded = await repo.loadProject('p-1');
    expect(loaded).toEqual({ project: parseProject(messy), revision: 2, shareId: null });
    expect(loaded!.project).not.toHaveProperty('ownerId');
    expect(loaded!.project.boxes.map((b) => b.quantity)).toEqual([2, 1]);
    expect(lastCall().url).toBe('/api/projects/p-1');
  });

  it('returns null for a missing project', async () => {
    fetchMock.mockResolvedValueOnce(json(404, { code: 'NOT_FOUND', message: 'Project not found' }));
    expect(await repo.loadProject('p-1')).toBeNull();
  });

  it('throws for a doc parseProject rejects', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { doc: 'junk', revision: 1, shareId: null }));
    await expect(repo.loadProject('p-1')).rejects.toMatchObject({ name: 'CloudError', code: 'INVALID_PROJECT' });
    fetchMock.mockResolvedValueOnce(json(200, { doc: { ...project, format: 99 }, revision: 1, shareId: null }));
    await expect(repo.loadProject('p-1')).rejects.toMatchObject({ code: 'NEWER_FORMAT' });
  });

  it('throws a CloudError for other failures', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { code: 'UNAUTHORIZED', message: 'Sign in' }));
    await expect(repo.loadProject('p-1')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED', message: 'Sign in' });
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const err = await repo.loadProject('p-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(repo.CloudError);
    expect((err as InstanceType<Repo['CloudError']>).offline).toBe(true);
  });
});

describe('loadShared', () => {
  it('parses the shared doc and returns null once sharing stops', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { name: 'Workshop', doc: { ...project, extra: 1 }, updatedAt: 't' }));
    expect(await repo.loadShared('s-1')).toEqual({ project, updatedAt: 't' });
    expect(lastCall().url).toBe('/api/shared/s-1');

    fetchMock.mockResolvedValueOnce(json(404, { code: 'NOT_FOUND', message: 'This project is not shared' }));
    expect(await repo.loadShared('s-1')).toBeNull();

    fetchMock.mockResolvedValueOnce(json(200, { name: 'x', doc: { boxes: [] }, updatedAt: 't' }));
    await expect(repo.loadShared('s-1')).rejects.toMatchObject({ code: 'INVALID_PROJECT' });
  });
});

describe('list, create, delete and share', () => {
  it('lists summaries', async () => {
    const summary = { id: 'p-1', name: 'Workshop', box_count: 1, updated_at: 't', share_id: null };
    fetchMock.mockResolvedValueOnce(json(200, { projects: [summary] }));
    expect(await repo.listProjects()).toEqual([summary]);
    expect(lastCall().init.method ?? 'GET').toBe('GET');

    fetchMock.mockResolvedValueOnce(json(401, { code: 'UNAUTHORIZED', message: 'Sign in' }));
    await expect(repo.listProjects()).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });

  it('creates with the doc only and surfaces the project limit', async () => {
    fetchMock.mockResolvedValueOnce(json(201, { id: 'p-9', revision: 1, updatedAt: 't' }));
    expect(await repo.createProject(project)).toEqual({ id: 'p-9', revision: 1 });
    expect(lastCall()).toMatchObject({ url: '/api/projects', init: { method: 'POST' }, body: { doc: project } });

    fetchMock.mockResolvedValueOnce(json(409, { code: 'PROJECT_LIMIT', message: 'You have reached the limit of 500 projects' }));
    await expect(repo.createProject(project)).rejects.toMatchObject({ status: 409, code: 'PROJECT_LIMIT' });
  });

  it('deletes, treating an already-missing project as deleted', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(repo.deleteProject('p-1')).resolves.toBeUndefined();
    expect(lastCall()).toMatchObject({ url: '/api/projects/p-1', init: { method: 'DELETE' } });

    fetchMock.mockResolvedValueOnce(json(404, { code: 'NOT_FOUND', message: 'Project not found' }));
    await expect(repo.deleteProject('p-1')).resolves.toBeUndefined();

    fetchMock.mockResolvedValueOnce(json(403, { code: 'INVALID_ORIGIN', message: 'nope' }));
    await expect(repo.deleteProject('p-1')).rejects.toMatchObject({ status: 403, code: 'INVALID_ORIGIN' });
  });

  it('turns sharing on and off', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { shareId: 's-1' }));
    expect(await repo.setSharing('p-1', true)).toBe('s-1');
    expect(lastCall()).toMatchObject({ url: '/api/projects/p-1/share', init: { method: 'POST' }, body: { on: true } });

    fetchMock.mockResolvedValueOnce(json(200, { shareId: null }));
    expect(await repo.setSharing('p-1', false)).toBeNull();
  });
});

describe('without VITE_CLOUD_ENABLED', () => {
  it('makes no requests', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_CLOUD_ENABLED', '');
    const disabled: Repo = await import('../../src/cloud/projects');
    expect(await disabled.saveProject('p-1', project, 1)).toMatchObject({ ok: false, reason: 'error' });
    await expect(disabled.listProjects()).rejects.toMatchObject({ code: 'CLOUD_DISABLED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
