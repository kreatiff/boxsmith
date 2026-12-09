import { currentRoute } from '../router';
import { apiFetch, CLOUD_ENABLED } from './http';

export { CLOUD_ENABLED };
export const TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined)?.trim() || null;

export const AUTH_HINT_KEY = 'boxsmith:auth:hint';

export type AuthUser = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  emailVerified?: boolean;
};

export type AuthCapabilities = {
  enabled: boolean;
  google: boolean;
  turnstileSiteKey: string | null;
  /** False when the server cannot send email (no Resend key outside local dev): hide magic links and password resets. */
  email: boolean;
  /** False when sign-up would dead-end because email verification is on without email delivery. */
  signUp?: boolean;
};

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; code?: string; message?: string; status: number };

async function api<T>(path: string, init: RequestInit = {}, captchaToken?: string): Promise<ApiResponse<T>> {
  const headers = new Headers(init.headers);
  if (captchaToken) headers.set('x-captcha-response', captchaToken);
  const r = await apiFetch(`/api/auth${path}`, { ...init, headers });
  if (r.ok) return { ok: true, data: r.data as T };
  return { ok: false, status: r.status, code: r.code, message: r.message };
}

export function setAuthHint(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(AUTH_HINT_KEY, '1');
    else localStorage.removeItem(AUTH_HINT_KEY);
  } catch {
    // Ignore blocked storage.
  }
}

/**
 * Avoid hitting `/api/auth/get-session` on startup for signed-out visitors unless a session or callback hint exists,
 * or the page is one only a signed-in user can see (`/p/<id>`).
 */
export function shouldInitAtStartup(): boolean {
  if (!CLOUD_ENABLED || typeof location === 'undefined') return false;
  if (currentRoute().kind === 'cloud') return true;
  const params = new URLSearchParams(location.search);
  if (params.has('token') || params.has('reset') || params.has('auth') || params.has('error')) return true;
  try {
    return localStorage.getItem(AUTH_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export const getCapabilities = () => api<AuthCapabilities>('/capabilities', { method: 'GET' });

export const getSession = () => api<{ session: unknown; user: AuthUser } | null>('/get-session', { method: 'GET' });

export const signInWithEmail = (email: string, password: string, callbackURL: string, captchaToken?: string) =>
  api<{ user: AuthUser }>('/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email, password, callbackURL }),
  }, captchaToken);

export const signUpWithEmail = (email: string, password: string, name: string, callbackURL: string, captchaToken?: string) =>
  api<{ user: AuthUser }>('/sign-up/email', {
    method: 'POST',
    body: JSON.stringify({ email, password, name, callbackURL }),
  }, captchaToken);

export const signInWithMagicLink = (email: string, callbackURL: string, captchaToken?: string) =>
  api<{ status: boolean }>('/sign-in/magic-link', {
    method: 'POST',
    body: JSON.stringify({ email, callbackURL }),
  }, captchaToken);

export const signInWithGoogle = (callbackURL: string, errorCallbackURL?: string) =>
  api<{ url?: string; redirect?: boolean }>('/sign-in/social', {
    method: 'POST',
    body: JSON.stringify(errorCallbackURL ? { provider: 'google', callbackURL, errorCallbackURL } : { provider: 'google', callbackURL }),
  });

export const sendVerificationEmail = (email: string, callbackURL: string, captchaToken?: string) =>
  api<{ status: boolean }>('/send-verification-email', {
    method: 'POST',
    body: JSON.stringify({ email, callbackURL }),
  }, captchaToken);

export const requestPasswordReset = (email: string, redirectTo: string, captchaToken?: string) =>
  api<{ status: boolean }>('/request-password-reset', {
    method: 'POST',
    body: JSON.stringify({ email, redirectTo }),
  }, captchaToken);

export const resetPassword = (newPassword: string, token: string) =>
  api<{ status: boolean }>('/reset-password', {
    method: 'POST',
    body: JSON.stringify({ newPassword, token }),
  });

export const changePassword = (currentPassword: string, newPassword: string) =>
  api<{ user?: AuthUser }>('/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });

export const signOut = () =>
  api<{ success: boolean }>('/sign-out', {
    method: 'POST',
    body: JSON.stringify({}),
  });

export const deleteAccount = (password?: string) =>
  api<{ success?: boolean }>('/delete-user', {
    method: 'POST',
    body: JSON.stringify(password ? { password } : {}),
  });
