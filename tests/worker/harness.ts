import { expect, vi } from 'vitest';
import worker from '../../worker/index';
import type { WorkerEnv } from '../../worker/env';
import { createD1, type D1Shim } from './d1';

export const PROD = 'https://boxsmith.1pod.top';
export const LOCAL = 'http://127.0.0.1:8787';
export const PASSWORD = 'Boxsmith123';

/** A Worker env on a fresh in-memory D1 with every migration applied. */
export function makeEnv(overrides: Partial<WorkerEnv> = {}): { env: WorkerEnv; d1: D1Shim } {
  const d1 = createD1();
  const env: WorkerEnv = {
    DB: d1.asD1(),
    ASSETS: { fetch: vi.fn(async () => new Response('asset ok')) } as unknown as Fetcher,
    VITE_SHARE_ENDPOINT: 'https://boxsmith-share.1pod.top',
    BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    REQUIRE_EMAIL_VERIFICATION: 'false',
    ...overrides,
  };
  return { env, d1 };
}

export type CallOptions = {
  method?: string;
  body?: unknown;
  /** Raw body text; wins over `body`. */
  text?: string;
  cookie?: string;
  /** `null` sends no Origin header. Defaults to the base URL's own origin for non-GET requests. */
  origin?: string | null;
  ip?: string;
  base?: string;
  headers?: Record<string, string>;
};

export function call(env: WorkerEnv, path: string, opts: CallOptions = {}): Promise<Response> {
  const method = opts.method ?? (opts.body !== undefined || opts.text !== undefined ? 'POST' : 'GET');
  const base = opts.base ?? PROD;
  const headers = new Headers(opts.headers);
  headers.set('cf-connecting-ip', opts.ip ?? '203.0.113.10');
  const origin = opts.origin === undefined ? (method === 'GET' ? null : base) : opts.origin;
  if (origin) headers.set('Origin', origin);
  if (opts.cookie) headers.set('Cookie', opts.cookie);
  let body: string | undefined;
  if (opts.text !== undefined) body = opts.text;
  else if (opts.body !== undefined) body = JSON.stringify(opts.body);
  if (body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return worker.fetch(new Request(`${base}${path}`, { method, headers, body }), env);
}

/** Sign up through Better Auth (email verification off) and return the session cookie header. */
export async function signUp(env: WorkerEnv, email: string, ip = '198.51.100.1'): Promise<{ cookie: string; userId: string }> {
  const res = await call(env, '/api/auth/sign-up/email', {
    body: { email, password: PASSWORD, name: email.split('@')[0] },
    ip,
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { user: { id: string } };
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  expect(cookie).toContain('session_token=');
  return { cookie, userId: data.user.id };
}

/** Silence console output and collect it, so tests can assert what would reach the Workers logs. */
export function captureConsole() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(
      args
        .map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a)))
        .join(' '),
    );
  };
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(record),
  );
  return { lines, info: spies[1], all: () => lines.join('\n') };
}
