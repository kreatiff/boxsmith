import { getMigrations } from 'better-auth/db/migration';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth } from '../../worker/auth';
import { EmailNotConfiguredError, sendAuthEmail } from '../../worker/email';
import { withRateLimitCode } from '../../worker/http';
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
    expect(limited.headers.get('X-Retry-After')).toBe(limited.headers.get('Retry-After'));
    expect(limited.headers.get('Content-Type')).toBe('application/json');

    // Another client is not affected.
    expect((await attempt('203.0.113.8')).status).toBe(401);

    const row = d1.sqlite.prepare('SELECT "count" FROM "rateLimit" WHERE "key" = ?').get('203.0.113.7|/sign-in/email');
    expect(row).toEqual({ count: 5 });
  });

  it('keeps the 429 response headers when adding the code', async () => {
    const original = new Response('{"message":"Too many requests. Please try again later."}', {
      status: 429,
      headers: { 'X-Retry-After': '42', 'Content-Type': 'text/plain', 'Content-Length': '55', Vary: 'Origin' },
    });
    const res = withRateLimitCode(original);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(res.headers.get('X-Retry-After')).toBe('42');
    expect(res.headers.get('Vary')).toBe('Origin');
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(res.headers.get('Content-Length')).toBeNull();
    expect(await res.json()).toEqual({ code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Please try again later.' });

    const ok = new Response('fine');
    expect(withRateLimitCode(ok)).toBe(ok);
  });

  it('does not count session checks', async () => {
    const { env, d1 } = makeEnv();
    const { cookie } = await signUp(env, 'reader@example.test', '203.0.113.30');
    const before = d1.sqlite.prepare('SELECT count(*) AS n FROM "rateLimit"').get();
    for (let i = 0; i < 5; i++) {
      expect((await call(env, '/api/auth/get-session', { cookie, ip: '203.0.113.30' })).status).toBe(200);
    }
    expect(d1.sqlite.prepare('SELECT count(*) AS n FROM "rateLimit"').get()).toEqual(before);
    expect(d1.sqlite.prepare('SELECT count(*) AS n FROM "rateLimit" WHERE "key" LIKE ?').get('%/get-session')).toEqual({ n: 0 });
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
  const emailRoutes = [
    ['/api/auth/sign-in/magic-link', (email: string) => ({ email, callbackURL: `${PROD}/` })],
    ['/api/auth/send-verification-email', (email: string) => ({ email, callbackURL: `${PROD}/` })],
    ['/api/auth/request-password-reset', (email: string) => ({ email, redirectTo: `${PROD}/` })],
  ] as const;

  it('answers every email route with 503 EMAIL_NOT_CONFIGURED up front on a production base URL', async () => {
    const { env, d1 } = makeEnv();
    await signUp(env, 'closed@example.test');
    const rateLimitRows = d1.sqlite.prepare('SELECT count(*) AS n FROM "rateLimit"').get();
    consoleCapture.lines.length = 0;

    for (const [path, body] of emailRoutes) {
      const answers = [];
      for (const email of ['closed@example.test', 'nobody@example.test']) {
        const res = await call(env, path, { body: body(email) });
        answers.push({ status: res.status, body: await res.json() });
      }
      // The same answer whether or not the account exists.
      expect(answers).toEqual([
        { status: 503, body: { code: 'EMAIL_NOT_CONFIGURED', message: 'Email delivery is not configured' } },
        { status: 503, body: { code: 'EMAIL_NOT_CONFIGURED', message: 'Email delivery is not configured' } },
      ]);
    }

    // Better Auth never ran: no tokens stored, nothing counted, nothing logged.
    expect(d1.sqlite.prepare('SELECT count(*) AS n FROM verification').get()).toEqual({ n: 0 });
    expect(d1.sqlite.prepare('SELECT count(*) AS n FROM "rateLimit"').get()).toEqual(rateLimitRows);
    expect(consoleCapture.lines).toEqual([]);
  });

  it('keeps the Better Auth backstop when a request reaches it anyway: 503 or a silent drop, never a logged link', async () => {
    const { env, d1 } = makeEnv();
    await signUp(env, 'backstop@example.test');
    consoleCapture.lines.length = 0;
    const auth = createAuth(env, PROD);
    const post = (path: string, body: unknown) =>
      auth.handler(
        new Request(`${PROD}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: PROD, 'cf-connecting-ip': '203.0.113.40' },
          body: JSON.stringify(body),
        }),
      );

    const magic = await post('/api/auth/sign-in/magic-link', { email: 'backstop@example.test', callbackURL: `${PROD}/` });
    expect(magic.status).toBe(503);
    expect(await magic.json()).toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });

    const verify = await post('/api/auth/send-verification-email', { email: 'backstop@example.test', callbackURL: `${PROD}/` });
    expect(verify.status).toBe(503);
    expect(await verify.json()).toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });

    // Better Auth awaits the reset send but catches and logs its error, so the response does not reveal accounts.
    const reset = await post('/api/auth/request-password-reset', { email: 'backstop@example.test', redirectTo: `${PROD}/` });
    expect(reset.status).toBe(200);

    expect(consoleCapture.all()).toContain('Email delivery is not configured');
    expect(leaked(consoleCapture.all())).toBe(false);
    expect(consoleCapture.all()).not.toContain('boxsmith:dev-email');
    // Tokens were stored for the magic link and reset (the link itself never left the Worker).
    expect((d1.sqlite.prepare('SELECT count(*) AS n FROM verification').get() as { n: number }).n).toBeGreaterThan(0);
  });

  it('passes the email routes through to Resend when RESEND_API_KEY is set', async () => {
    const { env } = makeEnv({ RESEND_API_KEY: 're_test_key' });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"id":"email_1"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await signUp(env, 'someone@example.test');
      fetchMock.mockClear();
      for (const [path, body] of emailRoutes) {
        const res = await call(env, path, { body: body('someone@example.test') });
        expect(res.status, path).toBe(200);
      }
    } finally {
      vi.unstubAllGlobals();
    }
    const sent = fetchMock.mock.calls.map(([url, init]) => ({ url, ...(JSON.parse(String(init.body)) as { to: string[]; subject: string }) }));
    expect(sent).toEqual([
      expect.objectContaining({ url: 'https://api.resend.com/emails', to: ['someone@example.test'], subject: 'Your Boxsmith sign-in link' }),
      expect.objectContaining({ url: 'https://api.resend.com/emails', to: ['someone@example.test'], subject: 'Confirm your Boxsmith email' }),
      expect.objectContaining({ url: 'https://api.resend.com/emails', to: ['someone@example.test'], subject: 'Reset your Boxsmith password' }),
    ]);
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

  it('hides email sign-up in capabilities and returns 503 EMAIL_NOT_CONFIGURED on prod without Resend when verification is on', async () => {
    const { env } = makeEnv({ REQUIRE_EMAIL_VERIFICATION: undefined });
    const caps = await call(env, '/api/auth/capabilities');
    expect(caps.status).toBe(200);
    expect(await caps.json()).toMatchObject({ email: false, signUp: false });

    const signUpRes = await call(env, '/api/auth/sign-up/email', {
      body: { email: 'newuser@example.test', password: 'Boxsmith1234', name: 'New User' },
      ip: '203.0.113.50',
    });
    expect(signUpRes.status).toBe(503);
    expect(await signUpRes.json()).toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });
  });
});

describe('Google OAuth & delete-user hardening', () => {
  it('starts Google OAuth cleanly, validates callback origins, and redirects OAuth callback errors into the app', async () => {
    const { env } = makeEnv({ GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec' });

    const startRes = await call(env, '/api/auth/sign-in/social', {
      body: { provider: 'google', callbackURL: `${PROD}/?auth=1`, errorCallbackURL: `${PROD}/` },
      ip: '203.0.113.60',
    });
    expect(startRes.status).toBe(200);
    const { url } = (await startRes.json()) as { url: string };
    const authUrl = new URL(url);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('redirect_uri')).toBe(`${PROD}/api/auth/callback/google`);
    expect(authUrl.searchParams.get('scope')).toBe('email profile openid');

    const badCb = await call(env, '/api/auth/sign-in/social', {
      body: { provider: 'google', callbackURL: 'https://evil.example/' },
      ip: '203.0.113.61',
    });
    expect(badCb.status).toBe(403);

    // An OAuth callback failure (even without state) redirects back into Boxsmith rather than /api/auth/error.
    const errCb = await call(env, '/api/auth/callback/google?error=access_denied', { ip: '203.0.113.62' });
    expect(errCb.status).toBe(302);
    const loc = errCb.headers.get('Location');
    expect(loc).toBeTruthy();
    const target = new URL(loc!, PROD);
    expect(target.origin).toBe(PROD);
    expect(target.pathname).toBe('/');
    expect(target.searchParams.has('error')).toBe(true);
  });

  it('requires a fresh session when deleting a passwordless account and cascades D1 projects + box_versions', async () => {
    const { env, d1 } = makeEnv();
    const { cookie, userId } = await signUp(env, 'del@example.test', '203.0.113.70');

    // Create a project and a box version for this user.
    const projRes = await call(env, '/api/projects', {
      cookie,
      body: { doc: { app: 'boxsmith', format: 2, name: 'Keep', boxes: [{ id: 'b1', name: 'B1', quantity: 1, params: {} }] } },
    });
    expect(projRes.status).toBe(201);
    const { id: pid } = (await projRes.json()) as { id: string };
    expect(
      (
        await call(env, `/api/projects/${pid}/boxes/b1/versions`, {
          cookie,
          body: { kind: 'named', label: 'v1', params: {} },
        })
      ).status,
    ).toBe(201);

    // Age session past 24h freshAge: delete-user without password fails with SESSION_EXPIRED.
    d1.sqlite
      .prepare('UPDATE "session" SET "createdAt" = ? WHERE "userId" = ?')
      .run(Date.now() - 48 * 3600 * 1000, userId);
    const staleRes = await call(env, '/api/auth/delete-user', { cookie, body: {}, ip: '203.0.113.71' });
    expect(staleRes.status).toBe(400);
    expect(await staleRes.json()).toMatchObject({ code: 'SESSION_EXPIRED' });

    // Restore fresh session timestamp: delete-user succeeds and cascades projects + box_versions.
    d1.sqlite.prepare('UPDATE "session" SET "createdAt" = ? WHERE "userId" = ?').run(Date.now(), userId);
    const okRes = await call(env, '/api/auth/delete-user', { cookie, body: {}, ip: '203.0.113.72' });
    expect(okRes.status).toBe(200);
    expect((d1.sqlite.prepare('SELECT count(*) AS n FROM "projects" WHERE "owner_id" = ?').get(userId) as { n: number }).n).toBe(0);
    expect((d1.sqlite.prepare('SELECT count(*) AS n FROM "box_versions" WHERE "project_id" = ?').get(pid) as { n: number }).n).toBe(0);
  });
});
