import { create } from 'zustand';
import {
  changePassword,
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

export type AuthStatus = 'unknown' | 'signed-out' | 'signed-in' | 'recovering';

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
  googleEnabled: boolean;
  /** False when the server cannot send email: the sign-in dialog hides magic links and password resets. */
  emailEnabled: boolean;
  turnstileSiteKey: string | null;
  init: () => Promise<void>;
  loadCapabilities: () => Promise<void>;
  signInWithGoogle: () => Promise<AuthResult>;
  sendMagicLink: (email: string, captchaToken?: string) => Promise<AuthResult>;
  signUp: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  signInWithPassword: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  resendConfirmation: (email: string, captchaToken?: string) => Promise<AuthResult>;
  sendPasswordReset: (email: string, captchaToken?: string) => Promise<AuthResult>;
  resetPasswordWithToken: (newPassword: string) => Promise<AuthResult>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<AuthResult>;
  /** Signs out, after the before-sign-out hook (see setBeforeSignOut) agrees. */
  signOut: () => Promise<void>;
  /** The server no longer knows this session (a 401): show the user as signed out, without the sign-out steps. */
  sessionEnded: () => void;
};

let initPromise: Promise<void> | null = null;
let capabilitiesPromise: Promise<void> | null = null;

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

function callbackUrl(extraQuery = 'auth=1'): string {
  const qs = extraQuery ? `?${extraQuery}` : '';
  return `${location.origin}${returnPath ?? location.pathname}${qs}`;
}

export const useAuthStore = create<AuthStore>()((set, get) => ({
  user: null,
  status: shouldInitAtStartup() ? 'unknown' : 'signed-out',
  resetToken: null,
  googleEnabled: true,
  emailEnabled: true,
  turnstileSiteKey: TURNSTILE_SITE_KEY,

  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const token = readResetTokenFromUrl();
      if (token) {
        stripAuthParamsFromUrl();
        set({ user: null, status: 'recovering', resetToken: token });
        return;
      }

      const res = await getSession();
      stripAuthParamsFromUrl();
      if (res.ok && res.data?.user) {
        setAuthHint(true);
        set({ user: res.data.user, status: 'signed-in', resetToken: null });
      } else {
        setAuthHint(false);
        set({ user: null, status: 'signed-out', resetToken: null });
      }
    })();
    return initPromise;
  },

  loadCapabilities: () => {
    if (capabilitiesPromise) return capabilitiesPromise;
    capabilitiesPromise = (async () => {
      const res = await getCapabilities();
      if (res.ok) {
        set({
          googleEnabled: res.data.google,
          // Servers from before the flag existed always tried to send.
          emailEnabled: res.data.email !== false,
          turnstileSiteKey: res.data.turnstileSiteKey || TURNSTILE_SITE_KEY,
        });
      }
    })();
    return capabilitiesPromise;
  },

  signInWithGoogle: async () => {
    const res = await apiSignInWithGoogle(callbackUrl('auth=1'));
    if (!res.ok) return mapAuthError(res);
    if (res.data.url && typeof location !== 'undefined') {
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
    if (sess.ok && sess.data?.user) {
      setAuthHint(true);
      set({ user: sess.data.user, status: 'signed-in', resetToken: null });
    }
    return { ok: true };
  },

  signInWithPassword: async (email, password, captchaToken) => {
    const res = await signInWithEmail(email, password, callbackUrl('auth=1'), captchaToken);
    if (!res.ok) return mapAuthError(res);
    setAuthHint(true);
    set({ user: res.data.user, status: 'signed-in', resetToken: null });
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

  signOut: async () => {
    if (beforeSignOut && !(await beforeSignOut())) return;
    await apiSignOut();
    setAuthHint(false);
    set({ user: null, status: 'signed-out', resetToken: null });
  },

  sessionEnded: () => {
    setAuthHint(false);
    set({ user: null, status: 'signed-out', resetToken: null });
  },
}));

export function resetAuthStoreForTests(): void {
  initPromise = null;
  capabilitiesPromise = null;
  returnPath = null;
  beforeSignOut = null;
  useAuthStore.setState({
    user: null,
    status: shouldInitAtStartup() ? 'unknown' : 'signed-out',
    resetToken: null,
    googleEnabled: true,
    emailEnabled: true,
    turnstileSiteKey: TURNSTILE_SITE_KEY,
  });
}
