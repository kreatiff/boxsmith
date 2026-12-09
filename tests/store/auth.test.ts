import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResponse, AuthCapabilities, AuthUser } from '../../src/cloud/auth';

const mockApi = vi.hoisted(() => ({
  getSession: vi.fn(async (): Promise<ApiResponse<{ session: unknown; user: AuthUser } | null>> => ({ ok: true, data: null })),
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
  deleteAccount: vi.fn(async () => ({ ok: true as const, data: { success: true } })),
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

import {
  mapAuthError,
  readAuthErrorFromUrl,
  resetAuthStoreForTests,
  setAfterAccountDelete,
  stripAuthParamsFromUrl,
  useAuthStore,
} from '../../src/store/useAuthStore';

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
    const { loc, replaceState } = stubBrowserUrl('https://boxsmith.1pod.top/app?foo=1&reset=1&token=abc&auth=1&error=access_denied#P=saved');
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
    expect(mockApi.signInWithGoogle).toHaveBeenCalledWith(
      'https://boxsmith.1pod.top/?auth=1',
      'https://boxsmith.1pod.top/',
    );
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

describe('when the session cannot be checked', () => {
  const user: AuthUser = { id: 'u1', email: 'maker@example.test', name: 'Maker' };
  const noNetwork = { ok: false as const, status: 0, code: 'NETWORK_ERROR', message: 'Failed to fetch' };
  const badGateway = { ok: false as const, status: 502, code: 'SERVER_ERROR', message: 'Bad Gateway' };

  beforeEach(() => {
    vi.useFakeTimers();
    // Something to listen on for `online`.
    vi.stubGlobal('window', new EventTarget());
  });

  afterEach(() => {
    resetAuthStoreForTests();
    vi.useRealTimers();
  });

  it('does not sign out on a network error, and asks again with backoff', async () => {
    const { loc } = stubBrowserUrl('https://boxsmith.1pod.top/p/abc?auth=1');
    mockApi.getSession.mockResolvedValueOnce(noNetwork).mockResolvedValueOnce(noNetwork);
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('unreachable');
    expect(useAuthStore.getState().user).toBeNull();
    // The hint that someone is signed in on this browser stays, and so does the sign-in link's marker.
    expect(mockApi.setAuthHint).not.toHaveBeenCalled();
    expect(loc.search).toBe('?auth=1');

    await vi.advanceTimersByTimeAsync(1_999);
    expect(mockApi.getSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockApi.getSession).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().status).toBe('unreachable');

    // Then 4 s: the server answers, and the user is signed in.
    mockApi.getSession.mockResolvedValueOnce({ ok: true, data: { session: {}, user } });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(mockApi.getSession).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockApi.getSession).toHaveBeenCalledTimes(3);
    expect(useAuthStore.getState().status).toBe('signed-in');
    expect(useAuthStore.getState().user).toEqual(user);
    expect(loc.search).toBe('');

    // Known now: no more tries.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockApi.getSession).toHaveBeenCalledTimes(3);
  });

  it('does not sign out on a 502, and asks again as soon as the browser is online', async () => {
    mockApi.getSession.mockResolvedValueOnce(badGateway);
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('unreachable');
    expect(mockApi.setAuthHint).not.toHaveBeenCalled();

    // The answer this time is "nobody": that is signed out.
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(mockApi.getSession).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().status).toBe('signed-out');
    expect(mockApi.setAuthHint).toHaveBeenCalledWith(false);

    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockApi.getSession).toHaveBeenCalledTimes(2);
  });

  it('counts a server without accounts as an answer', async () => {
    mockApi.getSession.mockResolvedValueOnce({ ok: false, status: 503, code: 'AUTH_NOT_CONFIGURED', message: 'Not configured' });
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('signed-out');
  });

  it('keeps a sign-in made while a check is still waiting for its answer', async () => {
    mockApi.getSession.mockResolvedValueOnce(noNetwork);
    await useAuthStore.getState().init();
    let answer!: (r: { ok: true; data: null }) => void;
    mockApi.getSession.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mockApi.getSession).toHaveBeenCalledTimes(2);

    await useAuthStore.getState().signInWithPassword('maker@example.test', 'not-a-real-password');
    expect(useAuthStore.getState().status).toBe('signed-in');
    answer({ ok: true, data: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(useAuthStore.getState().status).toBe('signed-in');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockApi.getSession).toHaveBeenCalledTimes(2);
  });
});

describe('sign-up capability and account deletion', () => {
  const user: AuthUser = { id: 'u1', email: 'maker@example.test', name: 'Maker' };

  it('tracks signUpEnabled from capabilities', async () => {
    mockApi.getCapabilities.mockResolvedValueOnce({
      ok: true as const,
      data: { enabled: true, google: false, turnstileSiteKey: null, email: false, signUp: false },
    });
    await useAuthStore.getState().loadCapabilities();
    expect(useAuthStore.getState().emailEnabled).toBe(false);
    expect(useAuthStore.getState().signUpEnabled).toBe(false);
  });

  it('keeps auth state when deleteAccount fails and clears it plus runs cleanup hook on success', async () => {
    const cleanup = vi.fn();
    setAfterAccountDelete(cleanup);
    await useAuthStore.getState().signInWithPassword(user.email, 'Boxsmith1234');
    expect(useAuthStore.getState().status).toBe('signed-in');

    mockApi.deleteAccount.mockResolvedValueOnce({ ok: false, status: 400, code: 'FRESH_SESSION_REQUIRED' } as never);
    const failed = await useAuthStore.getState().deleteAccount();
    expect(failed).toEqual({
      ok: false,
      code: 'FRESH_SESSION_REQUIRED',
      message: 'Please sign out and sign back in, or enter your password, before deleting your account',
    });
    expect(cleanup).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('signed-in');

    const ok = await useAuthStore.getState().deleteAccount('Boxsmith1234');
    expect(ok).toEqual({ ok: true });
    expect(mockApi.deleteAccount).toHaveBeenLastCalledWith('Boxsmith1234');
    expect(cleanup).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().status).toBe('signed-out');
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('retries loadCapabilities after a transient failure and surfaces URL auth errors on init', async () => {
    mockApi.getCapabilities.mockResolvedValueOnce({ ok: false, status: 502, code: 'SERVER_ERROR' } as never);
    await useAuthStore.getState().loadCapabilities();
    expect(useAuthStore.getState().capabilitiesLoaded).toBe(false);

    await useAuthStore.getState().loadCapabilities();
    expect(useAuthStore.getState().capabilitiesLoaded).toBe(true);
    expect(mockApi.getCapabilities).toHaveBeenCalledTimes(2);

    const { loc } = stubBrowserUrl('https://boxsmith.1pod.top/?error=access_denied#P=keep');
    expect(readAuthErrorFromUrl()).toBe('Google sign-in was cancelled');
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().authError).toBe('Google sign-in was cancelled');
    expect(loc.search).toBe('');
    expect(loc.hash).toBe('#P=keep');
  });

  it('keeps signed-in state if signOut fails with 500 and clears it on 401', async () => {
    await useAuthStore.getState().signInWithPassword(user.email, 'Boxsmith1234');
    mockApi.signOut.mockResolvedValueOnce({ ok: false, status: 500, code: 'SERVER_ERROR' } as never);
    const failed = await useAuthStore.getState().signOut();
    expect(failed.ok).toBe(false);
    expect(useAuthStore.getState().status).toBe('signed-in');

    mockApi.signOut.mockResolvedValueOnce({ ok: false, status: 401, code: 'UNAUTHORIZED' } as never);
    const alreadyGone = await useAuthStore.getState().signOut();
    expect(alreadyGone).toEqual({ ok: true });
    expect(useAuthStore.getState().status).toBe('signed-out');
  });
});
