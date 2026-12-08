import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthCapabilities, AuthUser } from '../../src/cloud/auth';

const mockApi = vi.hoisted(() => ({
  getSession: vi.fn(async () => ({ ok: true as const, data: null as { session: unknown; user: AuthUser } | null })),
  getCapabilities: vi.fn(async () => ({
    ok: true as const,
    data: { enabled: true, google: false, turnstileSiteKey: 'ts-live', email: true } as AuthCapabilities,
  })),
  signInWithEmail: vi.fn(async () => ({ ok: true as const, data: { user: { id: 'u1', email: 'maker@example.test' } } })),
  signUpWithEmail: vi.fn(async () => ({ ok: true as const, data: { user: { id: 'u1', email: 'maker@example.test' } } })),
  signInWithMagicLink: vi.fn(async () => ({ ok: true as const, data: { status: true } })),
  signInWithGoogle: vi.fn(async () => ({ ok: true as const, data: { url: 'https://accounts.google.com/o/oauth2/v2/auth', redirect: true } })),
  sendVerificationEmail: vi.fn(async () => ({ ok: true as const, data: { status: true } })),
  requestPasswordReset: vi.fn(async () => ({ ok: true as const, data: { status: true } })),
  resetPassword: vi.fn(async () => ({ ok: true as const, data: { status: true } })),
  changePassword: vi.fn(async () => ({ ok: true as const, data: {} })),
  signOut: vi.fn(async () => ({ ok: true as const, data: { success: true } })),
  setAuthHint: vi.fn(),
  shouldInitAtStartup: vi.fn(() => false),
}));

vi.mock('../../src/cloud/auth', () => ({
  CLOUD_ENABLED: true,
  TURNSTILE_SITE_KEY: null,
  AUTH_HINT_KEY: 'boxsmith:auth:hint',
  ...mockApi,
}));

import { mapAuthError, resetAuthStoreForTests, stripAuthParamsFromUrl, useAuthStore } from '../../src/store/useAuthStore';

function stubBrowserUrl(href: string) {
  const url = new URL(href);
  const assign = vi.fn();
  const loc = { origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash, assign };
  const replaceState = vi.fn((_s: unknown, _t: string, next: string) => {
    const updated = new URL(next, url.origin);
    loc.pathname = updated.pathname;
    loc.search = updated.search;
    loc.hash = updated.hash;
  });
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', { replaceState });
  return { loc, replaceState, assign };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.getSession.mockResolvedValue({ ok: true, data: null });
  stubBrowserUrl('https://boxsmith.1pod.top/');
  resetAuthStoreForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('mapAuthError', () => {
  it('maps Better Auth error codes to friendly messages', () => {
    expect(mapAuthError({ code: 'INVALID_EMAIL_OR_PASSWORD' })).toEqual({
      ok: false,
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Wrong email or password',
    });
    expect(mapAuthError({ code: 'EMAIL_NOT_VERIFIED' })).toEqual({
      ok: false,
      code: 'EMAIL_NOT_VERIFIED',
      message: 'Confirm your email first',
      needsConfirmation: true,
    });
    expect(mapAuthError({ code: 'WEAK_PASSWORD' }).message).toContain('10 characters');
    expect(mapAuthError({ code: 'TOO_MANY_REQUESTS' }).message).toContain('Too many attempts');
    expect(mapAuthError({ code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' }).message).toContain('already has an account');
    expect(mapAuthError({ code: 'CAPTCHA_VERIFICATION_FAILED' }).message).toContain('Security check failed');
    expect(mapAuthError({ code: 'TOKEN_EXPIRED' }).message).toContain('reset link has expired');
    expect(mapAuthError({ code: 'INVALID_PASSWORD' }).message).toBe('Current password is incorrect');
  });
});

describe('stripAuthParamsFromUrl', () => {
  it('removes auth query params while keeping unrelated query params and #P= hash', () => {
    const { loc, replaceState } = stubBrowserUrl('https://boxsmith.1pod.top/app?foo=1&reset=1&token=abc&auth=1#P=saved');
    stripAuthParamsFromUrl();
    expect(replaceState).toHaveBeenCalledWith(null, '', '/app?foo=1#P=saved');
    expect(loc.search).toBe('?foo=1');
    expect(loc.hash).toBe('#P=saved');
  });
});

describe('auth API error responses', () => {
  it('maps the Worker 429 and other code-less errors to friendly messages', async () => {
    vi.resetModules();
    vi.doUnmock('../../src/cloud/auth');
    vi.stubEnv('VITE_CLOUD_ENABLED', 'true');
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const { signInWithEmail } = await import('../../src/cloud/auth');
    const jsonResponse = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const messageFor = async (res: Response) => {
      fetchMock.mockResolvedValueOnce(res);
      const result = await signInWithEmail('maker@example.test', 'Boxsmith123', 'https://boxsmith.1pod.top/');
      if (result.ok) throw new Error('expected an error');
      return mapAuthError(result).message;
    };

    // What the Worker returns once Better Auth's limiter trips (tests/worker/auth-hardening.test.ts).
    expect(
      await messageFor(jsonResponse(429, { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Please try again later.' })),
    ).toBe('Too many attempts, try again in a few minutes');
    // Better Auth's own 429 body has no code; status alone is enough.
    expect(await messageFor(jsonResponse(429, { message: 'Too many requests. Please try again later.' }))).toBe(
      'Too many attempts, try again in a few minutes',
    );
    expect(await messageFor(new Response('', { status: 500, statusText: 'Internal Server Error' }))).toContain(
      'server ran into a problem',
    );
    expect(
      await messageFor(jsonResponse(503, { code: 'EMAIL_NOT_CONFIGURED', message: 'Email delivery is not configured' })),
    ).toContain('cannot send email');
  });

  it('keeps the auth client result shapes on the shared fetch wrapper', async () => {
    vi.resetModules();
    vi.doUnmock('../../src/cloud/auth');
    vi.stubEnv('VITE_CLOUD_ENABLED', 'true');
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const auth = await import('../../src/cloud/auth');

    const caps = { enabled: true, google: false, turnstileSiteKey: null, email: false };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(caps), { status: 200 }));
    expect(await auth.getCapabilities()).toEqual({ ok: true, data: caps });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/capabilities');
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe('same-origin');

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(await auth.signInWithMagicLink('maker@example.test', 'https://boxsmith.1pod.top/', 'cap-1')).toEqual({ ok: true, data: {} });
    const headers = new Headers(fetchMock.mock.calls[1][1]?.headers);
    expect(headers.get('x-captcha-response')).toBe('cap-1');
    expect(headers.get('Content-Type')).toBe('application/json');

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await auth.getSession()).toEqual({ ok: false, status: 0, code: 'NETWORK_ERROR', message: 'Failed to fetch' });

    vi.resetModules();
    vi.stubEnv('VITE_CLOUD_ENABLED', '');
    const disabled = await import('../../src/cloud/auth');
    expect(await disabled.getSession()).toEqual({
      ok: false,
      status: 503,
      code: 'CLOUD_DISABLED',
      message: 'Cloud saving is not configured',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('shouldInitAtStartup', () => {
  it('detects auth hint and redirect params safely without throwing on blocked storage', async () => {
    vi.resetModules();
    vi.doUnmock('../../src/cloud/auth');
    vi.stubEnv('VITE_CLOUD_ENABLED', 'true');

    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
    });

    stubBrowserUrl('https://boxsmith.1pod.top/');
    const { AUTH_HINT_KEY, shouldInitAtStartup } = await import('../../src/cloud/auth');
    expect(shouldInitAtStartup()).toBe(false);

    stubBrowserUrl('https://boxsmith.1pod.top/?reset=1&token=t1');
    expect(shouldInitAtStartup()).toBe(true);

    stubBrowserUrl('https://boxsmith.1pod.top/');
    map.set(AUTH_HINT_KEY, '1');
    expect(shouldInitAtStartup()).toBe(true);

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(shouldInitAtStartup()).toBe(false);
  });
});

describe('email capability', () => {
  it('turns email features off when the server says it cannot send email', async () => {
    expect(useAuthStore.getState().emailEnabled).toBe(true);
    mockApi.getCapabilities.mockResolvedValueOnce({
      ok: true,
      data: { enabled: true, google: false, turnstileSiteKey: null, email: false },
    });
    await useAuthStore.getState().loadCapabilities();
    expect(useAuthStore.getState().emailEnabled).toBe(false);

    resetAuthStoreForTests();
    expect(useAuthStore.getState().emailEnabled).toBe(true);
    // A server from before the flag existed always tried to send.
    mockApi.getCapabilities.mockResolvedValueOnce({ ok: true, data: { enabled: true, google: false, turnstileSiteKey: null } } as never);
    await useAuthStore.getState().loadCapabilities();
    expect(useAuthStore.getState().emailEnabled).toBe(true);
  });
});

describe('useAuthStore', () => {
  it('restores session on init and handles password recovery token URLs', async () => {
    const user: AuthUser = { id: 'u1', email: 'maker@example.test', name: 'Maker' };
    mockApi.getSession.mockResolvedValueOnce({ ok: true, data: { session: {}, user } });
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('signed-in');
    expect(useAuthStore.getState().user).toEqual(user);
    expect(mockApi.setAuthHint).toHaveBeenCalledWith(true);

    await useAuthStore.getState().signOut();
    expect(useAuthStore.getState().status).toBe('signed-out');
    expect(mockApi.setAuthHint).toHaveBeenCalledWith(false);

    resetAuthStoreForTests();
    const { loc } = stubBrowserUrl('https://boxsmith.1pod.top/?reset=1&token=tok-999#P=abc');
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('recovering');
    expect(useAuthStore.getState().resetToken).toBe('tok-999');
    expect(loc.search).toBe('');
    expect(loc.hash).toBe('#P=abc');

    const res = await useAuthStore.getState().resetPasswordWithToken('Boxsmith1234');
    expect(res).toEqual({ ok: true });
    expect(mockApi.resetPassword).toHaveBeenCalledWith('Boxsmith1234', 'tok-999');
    expect(useAuthStore.getState().status).toBe('signed-out');
  });

  it('forwards captcha tokens, updates capabilities, and handles sign-in / sign-up / password change', async () => {
    const { assign } = stubBrowserUrl('https://boxsmith.1pod.top/');

    await useAuthStore.getState().loadCapabilities();
    expect(useAuthStore.getState().googleEnabled).toBe(false);
    expect(useAuthStore.getState().turnstileSiteKey).toBe('ts-live');

    mockApi.signInWithEmail.mockResolvedValueOnce({ ok: false, status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' } as never);
    const bad = await useAuthStore.getState().signInWithPassword('maker@example.test', 'wrong', 'cap-1');
    expect(bad).toEqual({ ok: false, code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Wrong email or password' });
    expect(mockApi.signInWithEmail).toHaveBeenCalledWith(
      'maker@example.test',
      'wrong',
      'https://boxsmith.1pod.top/?auth=1',
      'cap-1',
    );

    await useAuthStore.getState().signInWithGoogle();
    expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth');

    await useAuthStore.getState().sendMagicLink('maker@example.test', 'cap-2');
    expect(mockApi.signInWithMagicLink).toHaveBeenCalledWith(
      'maker@example.test',
      'https://boxsmith.1pod.top/?auth=1',
      'cap-2',
    );

    await useAuthStore.getState().signUp('maker@example.test', 'Boxsmith1234', 'cap-3');
    expect(mockApi.signUpWithEmail).toHaveBeenCalledWith(
      'maker@example.test',
      'Boxsmith1234',
      'maker',
      'https://boxsmith.1pod.top/?auth=1',
      'cap-3',
    );

    await useAuthStore.getState().resendConfirmation('maker@example.test', 'cap-4');
    expect(mockApi.sendVerificationEmail).toHaveBeenCalledWith(
      'maker@example.test',
      'https://boxsmith.1pod.top/?auth=1',
      'cap-4',
    );

    await useAuthStore.getState().sendPasswordReset('maker@example.test', 'cap-5');
    expect(mockApi.requestPasswordReset).toHaveBeenCalledWith(
      'maker@example.test',
      'https://boxsmith.1pod.top/?reset=1',
      'cap-5',
    );

    await useAuthStore.getState().changePassword('Boxsmith1234', 'Boxsmith5678');
    expect(mockApi.changePassword).toHaveBeenCalledWith('Boxsmith1234', 'Boxsmith5678');
  });
});
