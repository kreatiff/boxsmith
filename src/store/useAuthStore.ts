import type { Subscription, User } from '@supabase/supabase-js';
import { create } from 'zustand';
import { shouldInitAtStartup, supabase } from '../cloud/supabase';

export type AuthStatus = 'unknown' | 'signed-out' | 'signed-in' | 'recovering';

export type AuthResult =
  | { ok: true }
  | { ok: false; code?: string; message: string; needsConfirmation?: boolean };

export type AuthErrorLike = { code?: string; message?: string } | null | undefined;

export function mapAuthError(err: AuthErrorLike): Exclude<AuthResult, { ok: true }> {
  const code = err?.code;
  switch (code) {
    case 'invalid_credentials':
      return { ok: false, code, message: 'Wrong email or password' };
    case 'email_not_confirmed':
      return { ok: false, code, message: 'Confirm your email first', needsConfirmation: true };
    case 'weak_password':
      return { ok: false, code, message: 'Use at least 10 characters with both letters and numbers' };
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return { ok: false, code, message: 'Too many attempts, try again in a few minutes' };
    case 'user_already_exists':
      return { ok: false, code, message: 'That email already has an account. Sign in instead' };
    case 'captcha_failed':
      return { ok: false, code, message: 'Security check failed. Please try again' };
    case 'email_address_not_authorized':
      return { ok: false, code, message: 'Email delivery is not configured for this address yet' };
    default:
      return { ok: false, code, message: err?.message || 'Something went wrong. Please try again' };
  }
}

const AUTH_QUERY_PARAMS = ['code', 'error', 'error_code', 'error_description'];

/** Drop PKCE `?code=` (and auth redirect error params) while keeping unrelated query params and `#P=`/`#p=` hashes. */
export function stripAuthCodeFromUrl(): void {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  const params = new URLSearchParams(location.search);
  let changed = false;
  for (const key of AUTH_QUERY_PARAMS) {
    if (params.has(key)) {
      params.delete(key);
      changed = true;
    }
  }
  if (!changed) return;
  const qs = params.toString();
  const nextUrl = `${location.pathname}${qs ? `?${qs}` : ''}${location.hash ?? ''}`;
  history.replaceState(null, '', nextUrl);
}

type AuthStore = {
  user: User | null;
  status: AuthStatus;
  init: () => Promise<void>;
  signInWithGoogle: () => Promise<AuthResult>;
  sendMagicLink: (email: string, captchaToken?: string) => Promise<AuthResult>;
  signUp: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  signInWithPassword: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  resendConfirmation: (email: string, captchaToken?: string) => Promise<AuthResult>;
  sendPasswordReset: (email: string, captchaToken?: string) => Promise<AuthResult>;
  setNewPassword: (password: string) => Promise<AuthResult>;
  signOut: () => Promise<void>;
};

let initPromise: Promise<void> | null = null;
let authSubscription: Subscription | null = null;

function redirectUrl(path = location.pathname): string {
  return `${location.origin}${path}`;
}

async function runAuthCall(fn: () => Promise<{ error: AuthErrorLike }>): Promise<AuthResult> {
  try {
    const { error } = await fn();
    if (error) return mapAuthError(error);
    return { ok: true };
  } catch (e) {
    return mapAuthError({ message: e instanceof Error ? e.message : String(e) });
  }
}

export const useAuthStore = create<AuthStore>()((set, get) => ({
  user: null,
  status: shouldInitAtStartup() ? 'unknown' : 'signed-out',

  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const client = await supabase();
        const { data: subData } = client.auth.onAuthStateChange((event, session) => {
          if (event === 'PASSWORD_RECOVERY') {
            set({ user: session?.user ?? null, status: 'recovering' });
            return;
          }
          if (session?.user) {
            set({ user: session.user, status: 'signed-in' });
          } else {
            set({ user: null, status: 'signed-out' });
          }
        });
        authSubscription = subData.subscription;

        const { data, error } = await client.auth.getSession();
        if (error) {
          set({ user: null, status: 'signed-out' });
        } else if (get().status !== 'recovering') {
          const user = data.session?.user ?? null;
          set({ user, status: user ? 'signed-in' : 'signed-out' });
        }
        stripAuthCodeFromUrl();
      } catch {
        set({ user: null, status: 'signed-out' });
      }
    })();
    return initPromise;
  },

  signInWithGoogle: async () => {
    await get().init();
    return runAuthCall(async () => {
      const client = await supabase();
      return client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: redirectUrl() },
      });
    });
  },

  sendMagicLink: async (email, captchaToken) => {
    await get().init();
    return runAuthCall(async () => {
      const client = await supabase();
      return client.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: redirectUrl(),
          ...(captchaToken ? { captchaToken } : {}),
        },
      });
    });
  },

  signUp: async (email, password, captchaToken) => {
    await get().init();
    return runAuthCall(async () => {
      const client = await supabase();
      return client.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: redirectUrl(),
          ...(captchaToken ? { captchaToken } : {}),
        },
      });
    });
  },

  signInWithPassword: async (email, password, captchaToken) => {
    await get().init();
    return runAuthCall(async () => {
      const client = await supabase();
      return client.auth.signInWithPassword({
        email,
        password,
        options: captchaToken ? { captchaToken } : undefined,
      });
    });
  },

  resendConfirmation: async (email, captchaToken) => {
    await get().init();
    return runAuthCall(async () => {
      const client = await supabase();
      return client.auth.resend({
        type: 'signup',
        email,
        options: {
          emailRedirectTo: redirectUrl(),
          ...(captchaToken ? { captchaToken } : {}),
        },
      });
    });
  },

  sendPasswordReset: async (email, captchaToken) => {
    await get().init();
    return runAuthCall(async () => {
      const client = await supabase();
      return client.auth.resetPasswordForEmail(email, {
        redirectTo: redirectUrl('/'),
        ...(captchaToken ? { captchaToken } : {}),
      });
    });
  },

  setNewPassword: async (password) => {
    await get().init();
    const res = await runAuthCall(async () => {
      const client = await supabase();
      return client.auth.updateUser({ password });
    });
    if (res.ok && get().status === 'recovering') {
      set({ status: get().user ? 'signed-in' : 'signed-out' });
    }
    return res;
  },

  signOut: async () => {
    try {
      const client = await supabase();
      await client.auth.signOut();
    } catch {
      // Even if signOut fails offline or unconfigured, clear local auth state.
    } finally {
      set({ user: null, status: 'signed-out' });
    }
  },
}));

export function resetAuthStoreForTests(): void {
  authSubscription?.unsubscribe();
  authSubscription = null;
  initPromise = null;
  useAuthStore.setState({ user: null, status: shouldInitAtStartup() ? 'unknown' : 'signed-out' });
}
