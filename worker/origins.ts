import type { WorkerEnv } from './env';

export const PRODUCTION_ORIGIN = 'https://boxsmith.1pod.top';

/** Vite dev servers and `wrangler dev`; trusted only while the Worker itself runs on localhost. */
export const LOCAL_DEV_ORIGINS = ['http://localhost:5173', 'http://localhost:5179', 'http://127.0.0.1:8787'];

/** The URL Better Auth treats as its own: `BETTER_AUTH_URL` when set, else the origin the request arrived on. */
export function resolveBaseURL(env: Pick<WorkerEnv, 'BETTER_AUTH_URL'>, requestUrl: string): string {
  return env.BETTER_AUTH_URL || new URL(requestUrl).origin;
}

/** True under `wrangler dev`: the base URL's host is `localhost` or `127.0.0.1`. */
export function isLocalDev(baseURL: string): boolean {
  const { hostname } = new URL(baseURL);
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

/**
 * Origins allowed to make state-changing requests: production, the base URL's own origin, and the localhost dev
 * origins only when the base URL is itself local. A production deploy therefore never trusts localhost pages.
 */
export function trustedOrigins(baseURL: string): string[] {
  const origins = new Set([PRODUCTION_ORIGIN, new URL(baseURL).origin]);
  if (isLocalDev(baseURL)) for (const origin of LOCAL_DEV_ORIGINS) origins.add(origin);
  return [...origins];
}

/** Exact match of an `Origin` header against {@link trustedOrigins}. Missing or `null` origins are not trusted. */
export function isTrustedOrigin(origin: string | null, baseURL: string): boolean {
  if (!origin || origin === 'null') return false;
  return trustedOrigins(baseURL).includes(origin);
}
