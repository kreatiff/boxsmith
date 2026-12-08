import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;

const mockFn = () => vi.fn<(...args: unknown[]) => Promise<{ error: null }>>(async () => ({ error: null }));

const mockState = {
  listeners: new Set<AuthListener>(),
  session: null as Session | null,
  getSessionError: null as { message: string } | null,
  signInWithOAuth: mockFn(),
  signInWithOtp: mockFn(),
  signUp: mockFn(),
  signInWithPassword: mockFn(),
  resend: mockFn(),
  resetPasswordForEmail: mockFn(),
  updateUser: mockFn(),
  signOut: mockFn(),
};

const fakeClient = {
  auth: {
    onAuthStateChange: (cb: AuthListener) => {
      mockState.listeners.add(cb);
      return {
        data: {
          subscription: {
            unsubscribe: () => mockState.listeners.delete(cb),
          },
        },
      };
    },
    getSession: async () => ({
      data: { session: mockState.session },
      error: mockState.getSessionError,
    }),
    signInWithOAuth: (...args: unknown[]) => mockState.signInWithOAuth(...args),
    signInWithOtp: (...args: unknown[]) => mockState.signInWithOtp(...args),
    signUp: (...args: unknown[]) => mockState.signUp(...args),
    signInWithPassword: (...args: unknown[]) => mockState.signInWithPassword(...args),
    resend: (...args: unknown[]) => mockState.resend(...args),
    resetPasswordForEmail: (...args: unknown[]) => mockState.resetPasswordForEmail(...args),
    updateUser: (...args: unknown[]) => mockState.updateUser(...args),
    signOut: () => mockState.signOut(),
  },
};

vi.mock('../../src/cloud/supabase', () => ({
  CLOUD_ENABLED: true,
  TURNSTILE_SITE_KEY: null,
  supabase: vi.fn(async () => fakeClient),
  shouldInitAtStartup: vi.fn(() => false),
}));

import { mapAuthError, resetAuthStoreForTests, stripAuthCodeFromUrl, useAuthStore } from '../../src/store/useAuthStore';

const fakeUser = { id: 'u1', email: 'maker@example.com' } as User;
const fakeSession = { user: fakeUser } as Session;

function stubBrowserUrl(href: string) {
  const url = new URL(href);
  const loc = { origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash };
  const replaceState = vi.fn((_s: unknown, _t: string, next: string) => {
    const updated = new URL(next, url.origin);
    loc.pathname = updated.pathname;
    loc.search = updated.search;
    loc.hash = updated.hash;
  });
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', { replaceState });
  return { loc, replaceState };
}

beforeEach(() => {
  mockState.listeners.clear();
  mockState.session = null;
  mockState.getSessionError = null;
  vi.clearAllMocks();
  stubBrowserUrl('https://boxsmith.1pod.top/');
  resetAuthStoreForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('mapAuthError', () => {
  it('maps Supabase auth codes to plain user messages', () => {
    expect(mapAuthError({ code: 'invalid_credentials' })).toEqual({
      ok: false,
      code: 'invalid_credentials',
      message: 'Wrong email or password',
    });
    expect(mapAuthError({ code: 'email_not_confirmed' })).toEqual({
      ok: false,
      code: 'email_not_confirmed',
      message: 'Confirm your email first',
      needsConfirmation: true,
    });
    expect(mapAuthError({ code: 'weak_password' }).message).toContain('10 characters');
    expect(mapAuthError({ code: 'over_email_send_rate_limit' }).message).toContain('Too many attempts');
    expect(mapAuthError({ code: 'over_request_rate_limit' }).message).toContain('Too many attempts');
    expect(mapAuthError({ code: 'user_already_exists' }).message).toContain('already has an account');
    expect(mapAuthError({ code: 'captcha_failed' }).message).toContain('Security check failed');
    expect(mapAuthError({ code: 'email_address_not_authorized' }).message).toContain('Email delivery');
    expect(mapAuthError({ message: 'Custom failure' }).message).toBe('Custom failure');
  });
});

describe('stripAuthCodeFromUrl', () => {
  it('removes PKCE code and auth errors while preserving other query params and #P= hash', () => {
    const { loc, replaceState } = stubBrowserUrl('https://boxsmith.1pod.top/app?foo=1&code=abc&error_code=x#P=xyz');
    stripAuthCodeFromUrl();
    expect(replaceState).toHaveBeenCalledWith(null, '', '/app?foo=1#P=xyz');
    expect(loc.search).toBe('?foo=1');
    expect(loc.hash).toBe('#P=xyz');
  });
});

describe('shouldInitAtStartup', () => {
  it('detects ?code= and Supabase auth tokens without throwing on blocked storage', async () => {
    vi.resetModules();
    vi.doUnmock('../../src/cloud/supabase');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');

    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      get length() {
        return map.size;
      },
      key: (i: number) => Array.from(map.keys())[i] ?? null,
    });

    stubBrowserUrl('https://boxsmith.1pod.top/');
    const { shouldInitAtStartup } = await import('../../src/cloud/supabase');
    expect(shouldInitAtStartup()).toBe(false);

    stubBrowserUrl('https://boxsmith.1pod.top/?code=pkce-123');
    expect(shouldInitAtStartup()).toBe(true);

    stubBrowserUrl('https://boxsmith.1pod.top/');
    map.set('sb-abc-auth-token', '{}');
    expect(shouldInitAtStartup()).toBe(true);

    vi.stubGlobal('localStorage', {
      get length(): number {
        throw new Error('blocked');
      },
    });
    expect(shouldInitAtStartup()).toBe(false);
  });
});

describe('useAuthStore', () => {
  it('initializes from session, handles PASSWORD_RECOVERY, and strips ?code=', async () => {
    const { loc } = stubBrowserUrl('https://boxsmith.1pod.top/?code=pkce-xyz#P=saved');
    mockState.session = fakeSession;
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('signed-in');
    expect(useAuthStore.getState().user).toEqual(fakeUser);
    expect(loc.search).toBe('');
    expect(loc.hash).toBe('#P=saved');

    for (const cb of mockState.listeners) cb('PASSWORD_RECOVERY', fakeSession);
    expect(useAuthStore.getState().status).toBe('recovering');

    const res = await useAuthStore.getState().setNewPassword('strongpass123');
    expect(res).toEqual({ ok: true });
    expect(mockState.updateUser).toHaveBeenCalledWith({ password: 'strongpass123' });
    expect(useAuthStore.getState().status).toBe('signed-in');

    await useAuthStore.getState().signOut();
    expect(useAuthStore.getState().status).toBe('signed-out');
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('forwards captcha tokens, redirect URLs, and maps errors on auth actions', async () => {
    mockState.signInWithPassword.mockResolvedValueOnce({ error: { code: 'invalid_credentials' } as never });
    const bad = await useAuthStore.getState().signInWithPassword('a@b.com', 'wrong', 'cap-1');
    expect(bad).toEqual({ ok: false, code: 'invalid_credentials', message: 'Wrong email or password' });
    expect(mockState.signInWithPassword).toHaveBeenCalledWith({
      email: 'a@b.com',
      password: 'wrong',
      options: { captchaToken: 'cap-1' },
    });

    await useAuthStore.getState().signInWithGoogle();
    expect(mockState.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: 'https://boxsmith.1pod.top/' },
    });

    await useAuthStore.getState().sendMagicLink('a@b.com', 'cap-2');
    expect(mockState.signInWithOtp).toHaveBeenCalledWith({
      email: 'a@b.com',
      options: { emailRedirectTo: 'https://boxsmith.1pod.top/', captchaToken: 'cap-2' },
    });

    await useAuthStore.getState().signUp('a@b.com', 'abc1234567', 'cap-3');
    expect(mockState.signUp).toHaveBeenCalledWith({
      email: 'a@b.com',
      password: 'abc1234567',
      options: { emailRedirectTo: 'https://boxsmith.1pod.top/', captchaToken: 'cap-3' },
    });

    await useAuthStore.getState().resendConfirmation('a@b.com', 'cap-4');
    expect(mockState.resend).toHaveBeenCalledWith({
      type: 'signup',
      email: 'a@b.com',
      options: { emailRedirectTo: 'https://boxsmith.1pod.top/', captchaToken: 'cap-4' },
    });

    await useAuthStore.getState().sendPasswordReset('a@b.com', 'cap-5');
    expect(mockState.resetPasswordForEmail).toHaveBeenCalledWith('a@b.com', {
      redirectTo: 'https://boxsmith.1pod.top/',
      captchaToken: 'cap-5',
    });
  });
});
