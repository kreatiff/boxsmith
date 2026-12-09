import { describe, expect, it, vi } from 'vitest';
import { validatePasswordStrength } from '../../worker/auth';
import worker from '../../worker/index';
import type { WorkerEnv } from '../../worker/env';

function makeEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  const db = {
    prepare: vi.fn(() => ({
      first: vi.fn(async () => ({ 1: 1 })),
    })),
  } as unknown as D1Database;

  const assets = {
    fetch: vi.fn(async () => new Response('asset ok', { status: 200 })),
  } as unknown as Fetcher;

  return {
    DB: db,
    ASSETS: assets,
    VITE_SHARE_ENDPOINT: 'https://boxsmith-share.1pod.top',
    BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    ...overrides,
  };
}

describe('validatePasswordStrength', () => {
  it('requires at least 10 characters with both letters and numbers', () => {
    expect(validatePasswordStrength('short1')).toBe(false);
    expect(validatePasswordStrength('onlyletterslong')).toBe(false);
    expect(validatePasswordStrength('123456789012')).toBe(false);
    expect(validatePasswordStrength('Boxsmith123')).toBe(true);
  });
});

describe('worker auth and routing', () => {
  it('returns /api/health status from D1 with no-store', async () => {
    const res = await worker.fetch(new Request('https://boxsmith.1pod.top/api/health'), makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('reports capabilities accurately without exposing secrets', async () => {
    const env = makeEnv({
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsec',
      TURNSTILE_SITE_KEY: 'ts-site',
    });
    const res = await worker.fetch(new Request('https://boxsmith.1pod.top/api/auth/capabilities'), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({
      enabled: true,
      google: true,
      turnstileSiteKey: 'ts-site',
      email: false,
      signUp: false,
    });
  });

  it('reports email as available with a Resend key, or without one only in local dev', async () => {
    const email = async (env: WorkerEnv, base: string) => {
      const res = await worker.fetch(new Request(`${base}/api/auth/capabilities`), env);
      return ((await res.json()) as { email: unknown }).email;
    };
    expect(await email(makeEnv(), 'https://boxsmith.1pod.top')).toBe(false);
    expect(await email(makeEnv({ RESEND_API_KEY: 're_test' }), 'https://boxsmith.1pod.top')).toBe(true);
    expect(await email(makeEnv(), 'http://127.0.0.1:8787')).toBe(true);
    expect(await email(makeEnv(), 'http://localhost:5173')).toBe(true);
    // BETTER_AUTH_URL decides, not the request host.
    expect(await email(makeEnv({ BETTER_AUTH_URL: 'https://boxsmith.1pod.top' }), 'http://127.0.0.1:8787')).toBe(false);
  });

  it('returns 503 on /api/auth/* when BETTER_AUTH_SECRET is missing', async () => {
    const env = makeEnv({ BETTER_AUTH_SECRET: undefined });
    const res = await worker.fetch(new Request('https://boxsmith.1pod.top/api/auth/get-session'), env);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' });
  });

  it('rejects weak passwords before invoking Better Auth and ignores mismatched field names', async () => {
    for (const [path, body] of [
      ['/api/auth/sign-up/email', { email: 'a@b.test', password: 'onlyletters' }],
      ['/api/auth/sign-up/email', { email: 'a@b.test', password: 'onlyletters', newPassword: 'ValidPassword123' }],
      ['/api/auth/reset-password', { newPassword: '1234567890', token: 'tok' }],
      ['/api/auth/change-password', { currentPassword: 'Boxsmith123', newPassword: 'short1' }],
    ] as const) {
      const res = await worker.fetch(
        new Request(`https://boxsmith.1pod.top${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        makeEnv({ RESEND_API_KEY: 're_test' }),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'WEAK_PASSWORD' });
    }
  });

  it('returns 404 for unknown /api/* routes and delegates non-API requests to ASSETS', async () => {
    const env = makeEnv();
    const apiRes = await worker.fetch(new Request('https://boxsmith.1pod.top/api/unknown'), env);
    expect(apiRes.status).toBe(404);
    expect(apiRes.headers.get('Content-Type')).toBe('application/json');
    expect(await apiRes.json()).toEqual({ code: 'NOT_FOUND', message: 'Not found' });

    const pageRes = await worker.fetch(new Request('https://boxsmith.1pod.top/p/123'), env);
    expect(pageRes.status).toBe(200);
    expect(await pageRes.text()).toBe('asset ok');
  });
});
