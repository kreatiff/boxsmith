export const CLOUD_ENABLED = import.meta.env.VITE_CLOUD_ENABLED === 'true';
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
};

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; code?: string; message?: string; status: number };

/** Codes for error responses that carry none (e.g. a 429 or a bare 500 from Cloudflare or Better Auth). */
export function fallbackErrorCode(status: number): string | undefined {
  if (status === 429) return 'TOO_MANY_REQUESTS';
  if (status >= 500) return 'SERVER_ERROR';
  return undefined;
}

async function api<T>(path: string, init: RequestInit = {}, captchaToken?: string): Promise<ApiResponse<T>> {
  if (!CLOUD_ENABLED) {
    return { ok: false, status: 503, code: 'CLOUD_DISABLED', message: 'Cloud saving is not configured' };
  }
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (captchaToken) headers.set('x-captcha-response', captchaToken);

  try {
    const res = await fetch(`/api/auth${path}`, {
      ...init,
      credentials: 'same-origin',
      headers,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: typeof parsed?.code === 'string' ? parsed.code : fallbackErrorCode(res.status),
        message: typeof parsed?.message === 'string' ? parsed.message : res.statusText || 'Request failed',
      };
    }
    return { ok: true, data: (parsed as T) ?? ({} as T) };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      message: e instanceof Error ? e.message : 'Network error',
    };
  }
}

export function setAuthHint(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(AUTH_HINT_KEY, '1');
    else localStorage.removeItem(AUTH_HINT_KEY);
  } catch {
    // Ignore blocked storage.
  }
}

/** Avoid hitting `/api/auth/get-session` on startup for signed-out visitors unless a session or callback hint exists. */
export function shouldInitAtStartup(): boolean {
  if (!CLOUD_ENABLED || typeof location === 'undefined') return false;
  const params = new URLSearchParams(location.search);
  if (params.has('token') || params.has('reset') || params.has('auth')) return true;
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

export const signInWithGoogle = (callbackURL: string) =>
  api<{ url?: string; redirect?: boolean }>('/sign-in/social', {
    method: 'POST',
    body: JSON.stringify({ provider: 'google', callbackURL }),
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
