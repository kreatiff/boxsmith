import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRoute, routePath } from '../src/router';

const ID = '0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c01';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('parseRoute', () => {
  it('knows the local project, cloud projects and shared views', () => {
    expect(parseRoute('/')).toEqual({ kind: 'local' });
    expect(parseRoute(`/p/${ID}`)).toEqual({ kind: 'cloud', id: ID });
    expect(parseRoute(`/p/${ID}/`)).toEqual({ kind: 'cloud', id: ID });
    expect(parseRoute(`/s/${ID}`)).toEqual({ kind: 'shared', id: ID });
  });

  it.each([
    '',
    '/p/',
    '/p/123',
    `/p/${ID.toUpperCase()}`,
    `/p/${ID}x`,
    `/p/${ID}/more`,
    `/x/${ID}`,
    `/p/${ID.replace(/-/g, '')}`,
    '/p/../../etc',
    `/app/p/${ID}`,
    '/reset-password',
  ])('treats %j as the local project', (path) => {
    expect(parseRoute(path)).toEqual({ kind: 'local' });
  });

  it('builds paths back', () => {
    for (const path of ['/', `/p/${ID}`, `/s/${ID}`]) expect(routePath(parseRoute(path))).toBe(path);
  });
});

describe('navigate', () => {
  function stubBrowser(pathname: string) {
    const loc = { pathname, search: '?auth=1', hash: '' };
    const go = (_s: unknown, _t: string, url: string) => {
      const u = new URL(url, 'https://x');
      Object.assign(loc, { pathname: u.pathname, search: u.search, hash: u.hash });
    };
    const popstate = new Set<() => void>();
    const history = { pushState: vi.fn(go), replaceState: vi.fn(go) };
    vi.stubGlobal('location', loc);
    vi.stubGlobal('history', history);
    vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => type === 'popstate' && popstate.add(fn) });
    /** Like the back button: the URL changes, then popstate fires. */
    const back = (path: string) => {
      go(null, '', path);
      popstate.forEach((fn) => fn());
    };
    return { loc, history, back };
  }

  it('pushes or replaces the URL and tells listeners, in order', async () => {
    const { loc, history, back } = stubBrowser('/');
    const router = await import('../src/router');
    const seen: string[] = [];
    router.onRouteChange((r) => seen.push(`first ${r.kind}`));
    const off = router.onRouteChange((r) => seen.push(`second ${r.kind}`));
    expect(router.currentRoute()).toEqual({ kind: 'local' });

    router.navigate({ kind: 'cloud', id: ID });
    expect(history.pushState).toHaveBeenCalledWith(null, '', `/p/${ID}`);
    expect(loc.search).toBe('');
    expect(router.currentRoute()).toEqual({ kind: 'cloud', id: ID });
    expect(seen).toEqual(['first cloud', 'second cloud']);

    router.navigate('/', { replace: true });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
    expect(seen.slice(2)).toEqual(['first local', 'second local']);

    off();
    back(`/s/${ID}`);
    expect(seen.slice(4)).toEqual(['first shared']);
  });
});
