import { create } from 'zustand';
import {
  changePassword,
  deleteAccount as apiDeleteAccount,
  getCapabilities,
  getSession,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
  setAuthHint,
  shouldInitAtStartup,
  signInWithEmail,
  signInWithGoogle as apiSignInWithGoogle,
  signInWithMagicLink,
  signOut as apiSignOut,
  signUpWithEmail,
  TURNSTILE_SITE_KEY,
  type AuthUser,
} from '../cloud/auth';

/**
 * - `unknown`: the session has not been checked yet.
 * - `unreachable`: it was checked, but the server did not answer (no network, a 5xx or a proxy error). Nobody counts as
 *   signed out: the check is tried again (see checkSession).
 * - `recovering`: opened from a password reset link.
 */
export type AuthStatus = 'unknown' | 'unreachable' | 'signed-out' | 'signed-in' | 'recovering';

export type AuthResult =
  | { ok: true }
  | { ok: false; code?: string; message: string; needsConfirmation?: boolean };

export type AuthErrorLike = { code?: string; message?: string } | null | undefined;

export function mapAuthError(err: AuthErrorLike): Exclude<AuthResult, { ok: true }> {
  const code = err?.code;
  switch (code) {
    case 'INVALID_EMAIL_OR_PASSWORD':
    case 'invalid_credentials':
      return { ok: false, code, message: 'Wrong email or password' };
    case 'INVALID_PASSWORD':
      return { ok: false, code, message: 'Current password is incorrect' };
    case 'EMAIL_NOT_VERIFIED':
    case 'email_not_confirmed':
      return { ok: false, code, message: 'Confirm your email first', needsConfirmation: true };
    case 'WEAK_PASSWORD':
    case 'PASSWORD_TOO_SHORT':
    case 'weak_password':
      return { ok: false, code, message: 'Use at least 10 characters with both letters and numbers' };
    case 'TOO_MANY_REQUESTS':
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return { ok: false, code, message: 'Too many attempts, try again in a few minutes' };
    case 'USER_ALREADY_EXISTS':
    case 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL':
    case 'user_already_exists':
      return { ok: false, code, message: 'That email already has an account. Sign in instead' };
    case 'CAPTCHA_VERIFICATION_FAILED':
    case 'MISSING_RESPONSE':
    case 'captcha_failed':
      return { ok: false, code, message: 'Security check failed. Please try again' };
    case 'INVALID_TOKEN':
    case 'TOKEN_EXPIRED':
      return { ok: false, code, message: 'That reset link has expired. Request a new one' };
    case 'SESSION_EXPIRED':
    case 'FRESH_SESSION_REQUIRED':
      return {
        ok: false,
        code,
        message: 'Please sign out and sign back in, or enter your password, before deleting your account',
      };
    case 'AUTH_NOT_CONFIGURED':
      return { ok: false, code, message: 'Accounts are not configured on this server yet' };
    case 'EMAIL_NOT_CONFIGURED':
      return { ok: false, code, message: 'This server cannot send email yet. Try another way to sign in' };
    case 'SERVER_ERROR':
      return { ok: false, code, message: 'The server ran into a problem. Please try again in a moment' };
    case 'NETWORK_ERROR':
      return { ok: false, code, message: 'Could not reach the server. Check your connection' };
    default:
      return { ok: false, code, message: err?.message || 'Something went wrong. Please try again' };
  }
}

const AUTH_QUERY_PARAMS = ['token', 'reset', 'auth', 'error', 'error_description'];

export function readResetTokenFromUrl(): string | null {
  if (typeof location === 'undefined') return null;
  const params = new URLSearchParams(location.search);
  const token = params.get('token');
  if (!token) return null;
  return params.has('reset') || location.pathname.includes('reset-password') ? token : null;
}

export function readAuthErrorFromUrl(): string | null {
  if (typeof location === 'undefined') return null;
  const raw = new URLSearchParams(location.search).get('error');
  if (!raw) return null;
  switch (raw) {
    case 'access_denied':
      return 'Google sign-in was cancelled';
    case 'state_mismatch':
    case 'state_not_found':
    case 'invalid_callback_request':
      return 'Sign-in expired. Please try again';
    case 'account_not_linked':
    case 'unable_to_link_account':
      return 'That email is already registered with another sign-in method';
    default:
      return 'Sign-in did not complete. Please try again';
  }
}

/** Drop auth redirect params (`?token=`, `?reset=`, `?auth=`, `?error=`) while preserving unrelated query params and `#P=`/`#p=` hashes. */
export function stripAuthParamsFromUrl(): void {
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
  user: AuthUser | null;
  status: AuthStatus;
  resetToken: string | null;
  authError: string | null;
  capabilitiesLoaded: boolean;
  googleEnabled: boolean;
  /** False when the server cannot send email: the sign-in dialog hides magic links and password resets. */
  emailEnabled: boolean;
  /** False when sign-up would dead-end because email verification is required without email delivery. */
  signUpEnabled: boolean;
  turnstileSiteKey: string | null;
  init: () => Promise<void>;
  /**
   * Ask the server who is signed in. No answer (see AuthStatus `unreachable`) asks again after 2, 4, 8 … 60 s, and at
   * once when the browser comes back online. An answer that arrives after a sign-in or sign-out is dropped.
   */
  checkSession: () => Promise<void>;
  loadCapabilities: () => Promise<void>;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<AuthResult>;
  sendMagicLink: (email: string, captchaToken?: string) => Promise<AuthResult>;
  signUp: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  signInWithPassword: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  resendConfirmation: (email: string, captchaToken?: string) => Promise<AuthResult>;
  sendPasswordReset: (email: string, captchaToken?: string) => Promise<AuthResult>;
  resetPasswordWithToken: (newPassword: string) => Promise<AuthResult>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<AuthResult>;
  /** Permanently deletes the signed-in account and runs the after-delete cleanup hook on success. */
  deleteAccount: (password?: string) => Promise<AuthResult>;
  /** Signs out, after the before-sign-out hook (see setBeforeSignOut) agrees. */
  signOut: () => Promise<AuthResult>;
  /** The server no longer knows this session (a 401): show the user as signed out, without the sign-out steps. */
  sessionEnded: () => void;
};

let initPromise: Promise<void> | null = null;
let capabilitiesPromise: Promise<void> | null = null;

/** The session check running now, if any. */
let checking: Promise<void> | null = null;
/** The next try of a session check that got no answer. */
let checkRetry: { timer: ReturnType<typeof setTimeout>; stop: () => void } | null = null;
let checkAttempts = 0;
/** Bumped whenever the session becomes known, so an answer to an older check never overrides a sign-in or sign-out. */
let sessionEpoch = 0;

/**
 * No answer about the session: no response at all, the server or a proxy failed, or it asked to wait. A server that has
 * no accounts set up does answer: nobody can be signed in there.
 */
const noAnswer = (res: { status: number; code?: string }) =>
  (res.status === 0 || res.status === 429 || res.status >= 500) &&
  res.code !== 'AUTH_NOT_CONFIGURED' &&
  res.code !== 'CLOUD_DISABLED';

function stopCheckRetry() {
  if (!checkRetry) return;
  clearTimeout(checkRetry.timer);
  checkRetry.stop();
  checkRetry = null;
}

function retryCheckLater(check: () => void) {
  stopCheckRetry();
  const timer = setTimeout(check, Math.min(60_000, 2_000 * 2 ** checkAttempts++));
  const online = typeof window !== 'undefined' ? window : null;
  online?.addEventListener('online', check);
  checkRetry = { timer, stop: () => online?.removeEventListener('online', check) };
}

/** Where Google and email links bring the user back to; the current page unless set. */
let returnPath: string | null = null;
/** Sign-in links (Google, magic link, confirmation) return to `path` (e.g. `/p/<id>`) instead of the current page. */
export function setAuthReturnPath(path: string | null): void {
  returnPath = path;
}

/** Runs before every sign-out; resolving false cancels it (see cloud/sync: unsaved cloud changes, device copies). */
let beforeSignOut: (() => Promise<boolean>) | null = null;
export function setBeforeSignOut(fn: (() => Promise<boolean>) | null): void {
  beforeSignOut = fn;
}

/** Runs immediately after account deletion succeeds so cloud sync leaves the active cloud route and drops local copies. */
let afterAccountDelete: (() => void) | null = null;
export function setAfterAccountDelete(fn: (() => void) | null): void {
  afterAccountDelete = fn;
}

function callbackUrl(extraQuery = 'auth=1'): string {
  const qs = extraQuery ? `?${extraQuery}` : '';
  return `${location.origin}${returnPath ?? location.pathname}${qs}`;
}

export const useAuthStore = create<AuthStore>()((set, get) => {
  /** The session is known: `user` is signed in, or nobody (null). */
  const known = (user: AuthUser | null) => {
    ++sessionEpoch;
    stopCheckRetry();
    checkAttempts = 0;
    setAuthHint(user !== null);
    set({ user, status: user ? 'signed-in' : 'signed-out', resetToken: null });
  };

  return {
    user: null,
    status: shouldInitAtStartup() ? 'unknown' : 'signed-out',
    resetToken: null,
    authError: null,
    capabilitiesLoaded: false,
    googleEnabled: true,
    emailEnabled: true,
    signUpEnabled: true,
    turnstileSiteKey: TURNSTILE_SITE_KEY,

    init: () => {
      if (initPromise) return initPromise;
      initPromise = (async () => {
        const token = readResetTokenFromUrl();
        if (token) {
          stripAuthParamsFromUrl();
          set({ user: null, status: 'recovering', resetToken: token, authError: null });
          return;
        }
        const urlError = readAuthErrorFromUrl();
        if (urlError) set({ authError: urlError });

        await get().checkSession();
      })();
      return initPromise;
    },

    checkSession: () => {
      if (checking) return checking;
      checking = (async () => {
        stopCheckRetry();
        const epoch = sessionEpoch;
        const res = await getSession();
        if (epoch !== sessionEpoch) return;
        if (!res.ok && noAnswer(res)) {
          // Not an answer: nobody is signed out, the hint stays, and the check runs again.
          set({ status: 'unreachable' });
          retryCheckLater(() => void get().checkSession());
          return;
        }
        stripAuthParamsFromUrl();
        known(res.ok && res.data?.user ? res.data.user : null);
      })().finally(() => {
        checking = null;
      });
      return checking;
    },

    loadCapabilities: () => {
      if (capabilitiesPromise) return capabilitiesPromise;
      capabilitiesPromise = (async () => {
        try {
          const res = await getCapabilities();
          if (res.ok) {
            set({
              capabilitiesLoaded: true,
              googleEnabled: res.data.google,
              // Servers from before the flag existed always tried to send.
              emailEnabled: res.data.email !== false,
              signUpEnabled: res.data.signUp !== false,
              turnstileSiteKey: res.data.turnstileSiteKey || TURNSTILE_SITE_KEY,
            });
          } else {
            capabilitiesPromise = null;
          }
        } catch {
          capabilitiesPromise = null;
        }
      })();
      return capabilitiesPromise;
    },

    clearAuthError: () => set({ authError: null }),

    signInWithGoogle: async () => {
      const errorURL = `${location.origin}${returnPath ?? location.pathname}`;
      const res = await apiSignInWithGoogle(callbackUrl('auth=1'), errorURL);
      if (!res.ok) return mapAuthError(res);
      if (!res.data?.url) {
        return { ok: false, message: 'Could not start Google sign-in. Please try again' };
      }
      if (typeof location !== 'undefined') {
        location.assign(res.data.url);
      }
      return { ok: true };
    },

    sendMagicLink: async (email, captchaToken) => {
      const res = await signInWithMagicLink(email, callbackUrl('auth=1'), captchaToken);
      return res.ok ? { ok: true } : mapAuthError(res);
    },

    signUp: async (email, password, captchaToken) => {
      const name = email.split('@')[0]?.trim() || 'Maker';
      const res = await signUpWithEmail(email, password, name, callbackUrl('auth=1'), captchaToken);
      if (!res.ok) return mapAuthError(res);
      // When email verification is disabled (e.g. local dev) Better Auth signs the user in immediately.
      const sess = await getSession();
      if (sess.ok && sess.data?.user) known(sess.data.user);
      return { ok: true };
    },

    signInWithPassword: async (email, password, captchaToken) => {
      const res = await signInWithEmail(email, password, callbackUrl('auth=1'), captchaToken);
      if (!res.ok) return mapAuthError(res);
      if (!res.data?.user) return { ok: false, message: 'Unexpected server response. Please try again' };
      known(res.data.user);
      return { ok: true };
    },

    resendConfirmation: async (email, captchaToken) => {
      const res = await sendVerificationEmail(email, callbackUrl('auth=1'), captchaToken);
      return res.ok ? { ok: true } : mapAuthError(res);
    },

    sendPasswordReset: async (email, captchaToken) => {
      const res = await requestPasswordReset(email, `${location.origin}/?reset=1`, captchaToken);
      return res.ok ? { ok: true } : mapAuthError(res);
    },

    resetPasswordWithToken: async (newPassword) => {
      const token = get().resetToken;
      if (!token) return { ok: false, message: 'That reset link has expired. Request a new one' };
      const res = await resetPassword(newPassword, token);
      if (!res.ok) return mapAuthError(res);
      set({ resetToken: null, status: get().user ? 'signed-in' : 'signed-out' });
      return { ok: true };
    },

    changePassword: async (currentPassword, newPassword) => {
      const res = await changePassword(currentPassword, newPassword);
      return res.ok ? { ok: true } : mapAuthError(res);
    },

    deleteAccount: async (password) => {
      const res = await apiDeleteAccount(password);
      if (!res.ok) return mapAuthError(res);
      afterAccountDelete?.();
      known(null);
      return { ok: true };
    },

    signOut: async () => {
      if (beforeSignOut && !(await beforeSignOut())) {
        return { ok: false, code: 'CANCELLED', message: 'Sign-out cancelled' };
      }
      const res = await apiSignOut();
      if (!res.ok && res.status !== 401) return mapAuthError(res);
      known(null);
      return { ok: true };
    },

    sessionEnded: () => known(null),
  };
});

export function resetAuthStoreForTests(): void {
  initPromise = null;
  capabilitiesPromise = null;
  checking = null;
  stopCheckRetry();
  checkAttempts = 0;
  returnPath = null;
  beforeSignOut = null;
  afterAccountDelete = null;
  useAuthStore.setState({
    user: null,
    status: shouldInitAtStartup() ? 'unknown' : 'signed-out',
    resetToken: null,
    authError: null,
    capabilitiesLoaded: false,
    googleEnabled: true,
    emailEnabled: true,
    signUpEnabled: true,
    turnstileSiteKey: TURNSTILE_SITE_KEY,
  });
}
