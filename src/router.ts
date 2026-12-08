/**
 * The app's three kinds of page:
 * - `/` (and any path it does not know): the local project, kept on this device.
 * - `/p/<uuid>`: one of the signed-in user's cloud projects.
 * - `/s/<uuid>`: a project someone shared (read-only view; until that view exists it behaves like `/`).
 *
 * Ids are the server's lowercase UUIDs; anything else is not a project path and means `/`. Navigation uses
 * `history.pushState` (or `replaceState`) and notifies listeners; the browser's back and forward buttons notify them
 * through `popstate`.
 */

export type Route = { kind: 'local' } | { kind: 'cloud'; id: string } | { kind: 'shared'; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT_PATH = /^\/([ps])\/([^/]+)\/?$/;

export const isProjectId = (s: string) => UUID.test(s);

export function parseRoute(pathname: string): Route {
  const m = PROJECT_PATH.exec(pathname);
  if (!m || !isProjectId(m[2])) return { kind: 'local' };
  return m[1] === 'p' ? { kind: 'cloud', id: m[2] } : { kind: 'shared', id: m[2] };
}

export function routePath(route: Route): string {
  if (route.kind === 'cloud') return `/p/${route.id}`;
  if (route.kind === 'shared') return `/s/${route.id}`;
  return '/';
}

export const currentRoute = (): Route => (typeof location === 'undefined' ? { kind: 'local' } : parseRoute(location.pathname));

type Listener = (route: Route) => void;
const listeners = new Set<Listener>();
let listening = false;

function notify() {
  const route = currentRoute();
  for (const fn of [...listeners]) fn(route);
}

/** Calls `fn` after every navigation, in the order the listeners were added. Returns an unsubscribe. */
export function onRouteChange(fn: Listener): () => void {
  listeners.add(fn);
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener('popstate', notify);
  }
  return () => void listeners.delete(fn);
}

/** Goes to `to` (a route, or a path with an optional query) without reloading the page. */
export function navigate(to: Route | string, { replace = false }: { replace?: boolean } = {}): void {
  const url = typeof to === 'string' ? to : routePath(to);
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
  notify();
}
