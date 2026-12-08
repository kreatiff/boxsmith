import { getMigrations } from 'better-auth/db/migration';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth } from '../../worker/auth';
import { EmailNotConfiguredError, sendAuthEmail } from '../../worker/email';
import { isLocalDev, isTrustedOrigin, trustedOrigins } from '../../worker/origins';
import { call, captureConsole, LOCAL, makeEnv, PROD, signUp } from './harness';

let consoleCapture: ReturnType<typeof captureConsole>;

beforeEach(() => {
  consoleCapture = captureConsole();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('D1 schema', () => {
  it('migrations/*.sql contain every table and column Better Auth expects, rateLimit included', async () => {
    const { env } = makeEnv();
    const { toBeCreated, toBeAdded } = await getMigrations(createAuth(env, PROD).options);
    expect(toBeCreated).toEqual([]);
    expect(toBeAdded).toEqual([]);
  });
});

describe('rate limiting', () => {
  it('returns 429 TOO_MANY_REQUESTS after 5 password sign-ins per minute from one IP, counted in D1', async () => {
    const { env, d1 } = makeEnv();
    const attempt = (ip: string) =>
      call(env, '/api/auth/sign-in/email', { body: { email: 'nobody@example.test', password: 'Wrongpass123' }, ip });

    for (let i = 0; i < 5; i++) expect((await attempt('203.0.113.7')).status).toBe(401);
    const limited = await attempt('203.0.113.7');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests. Please try again later.',
    });
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Another client is not affected.
    expect((await attempt('203.0.113.8')).status).toBe(401);

    const row = d1.sqlite.prepare('SELECT "count" FROM "rateLimit" WHERE "key" = ?').get('203.0.113.7|/sign-in/email');
    expect(row).toEqual({ count: 5 });
  });

  it('allows 3 sign-ups per minute per IP', async () => {
    const { env } = makeEnv();
    for (let i = 0; i < 3; i++) await signUp(env, `maker${i}@example.test`, '203.0.113.20');
    const res = await call(env, '/api/auth/sign-up/email', {
      body: { email: 'maker3@example.test', password: 'Boxsmith123', name: 'm' },
      ip: '203.0.113.20',
    });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
});

describe('trusted origins', () => {
  it('trusts localhost dev origins only when the base URL is local', () => {
    expect(trustedOrigins(PROD)).toEqual([PROD]);
    expect(trustedOrigins('https://boxsmith.example.workers.dev')).toEqual([PROD, 'https://boxsmith.example.workers.dev']);
    expect(trustedOrigins(LOCAL)).toEqual(
      expect.arrayContaining([PROD, LOCAL, 'http://localhost:5173', 'http://localhost:5179']),
    );
    expect(trustedOrigins('http://localhost:8787')).toContain('http://localhost:5173');

    expect(isLocalDev('http://localhost:5173')).toBe(true);
    expect(isLocalDev('http://127.0.0.1:8787')).toBe(true);
    expect(isLocalDev('https://localhost.example.com')).toBe(false);
    expect(isLocalDev(PROD)).toBe(false);

    expect(isTrustedOrigin('http://localhost:5173', PROD)).toBe(false);
    expect(isTrustedOrigin('http://localhost:5173', LOCAL)).toBe(true);
    expect(isTrustedOrigin(null, PROD)).toBe(false);
    expect(isTrustedOrigin('null', PROD)).toBe(false);
  });

  const browserHeaders = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };

  it('rejects a localhost Origin on the production base URL', async () => {
    const { env } = makeEnv();
    const { cookie } = await signUp(env, 'prod@example.test');

    const signIn = await call(env, '/api/auth/sign-in/email', {
      body: { email: 'prod@example.test', password: 'Boxsmith123' },
      origin: 'http://localhost:5173',
      headers: browserHeaders,
    });
    expect(signIn.status).toBe(403);
    expect(await signIn.json()).toMatchObject({ code: 'INVALID_ORIGIN' });

    const signOut = await call(env, '/api/auth/sign-out', { body: {}, cookie, origin: 'http://localhost:5173' });
    expect(signOut.status).toBe(403);

    const callback = await call(env, '/api/auth/sign-in/email', {
      body: { email: 'prod@example.test', password: 'Boxsmith123', callbackURL: 'http://localhost:5173/' },
    });
    expect(callback.status).toBe(403);
    expect(await callback.json()).toMatchObject({ code: 'INVALID_CALLBACK_URL' });

    // The production origin itself is fine.
    const ok = await call(env, '/api/auth/sign-in/email', {
      body: { email: 'prod@example.test', password: 'Boxsmith123', callbackURL: `${PROD}/` },
      origin: PROD,
      headers: { ...browserHeaders, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(ok.status).toBe(200);
  });

  it('accepts the localhost Origin under wrangler dev', async () => {
    const { env } = makeEnv();
    const { cookie } = await signUp(env, 'dev@example.test');

    const signIn = await call(env, '/api/auth/sign-in/email', {
      base: LOCAL,
      body: { email: 'dev@example.test', password: 'Boxsmith123', callbackURL: 'http://localhost:5173/' },
      origin: 'http://localhost:5173',
      headers: { ...browserHeaders, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(signIn.status).toBe(200);

    const signOut = await call(env, '/api/auth/sign-out', { base: LOCAL, body: {}, cookie, origin: 'http://localhost:5173' });
    expect(signOut.status).toBe(200);
  });
});

describe('auth email without RESEND_API_KEY', () => {
  const leaked = (text: string) => /magic-link\/verify|reset-password\/|verify-email|token=/i.test(text);

  it('fails closed on a production base URL: the request fails and no link is logged', async () => {
    const { env } = makeEnv();
    await signUp(env, 'closed@example.test');

    const magic = await call(env, '/api/auth/sign-in/magic-link', {
      body: { email: 'closed@example.test', callbackURL: `${PROD}/` },
    });
    expect(magic.status).toBe(503);
    expect(await magic.json()).toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });

    const verify = await call(env, '/api/auth/send-verification-email', {
      body: { email: 'closed@example.test', callbackURL: `${PROD}/` },
    });
    expect(verify.status).toBe(503);
    expect(await verify.json()).toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });

    // Better Auth sends reset emails in the background and hides failures, so responses don't reveal accounts.
    const reset = await call(env, '/api/auth/request-password-reset', {
      body: { email: 'closed@example.test', redirectTo: `${PROD}/` },
    });
    expect(reset.status).toBe(200);

    expect(consoleCapture.lines.length).toBeGreaterThan(0);
    expect(leaked(consoleCapture.all())).toBe(false);
    expect(consoleCapture.all()).not.toContain('boxsmith:dev-email');
  });

  it('logs the email under wrangler dev, as before', async () => {
    const { env } = makeEnv();
    const res = await call(env, '/api/auth/sign-in/magic-link', {
      base: LOCAL,
      body: { email: 'local@example.test', callbackURL: 'http://localhost:5173/' },
      origin: 'http://localhost:5173',
    });
    expect(res.status).toBe(200);
    const logged = consoleCapture.lines.find((l) => l.includes('boxsmith:dev-email'));
    expect(logged).toBeDefined();
    expect(JSON.parse(logged!)).toMatchObject({ to: 'local@example.test', subject: 'Your Boxsmith sign-in link' });
    expect(logged).toContain(`${LOCAL}/api/auth/magic-link/verify?token=`);
  });

  it('sendAuthEmail throws without logging outside local dev', async () => {
    const { env } = makeEnv();
    const msg = { to: 'a@example.test', subject: 's', text: 'https://x.test/?token=secret', html: '' };
    await expect(sendAuthEmail(env, msg, { localDev: false })).rejects.toBeInstanceOf(EmailNotConfiguredError);
    expect(consoleCapture.lines).toEqual([]);
    await sendAuthEmail(env, msg, { localDev: true });
    expect(consoleCapture.info).toHaveBeenCalledOnce();
  });
});
