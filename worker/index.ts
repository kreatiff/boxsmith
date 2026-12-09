import { createAuth, validatePasswordStrength } from './auth';
import type { WorkerEnv } from './env';
import { apiError, json, withRateLimitCode } from './http';
import { isLocalDev, resolveBaseURL } from './origins';
import { handleProjects, isProjectsPath } from './projects';

const PASSWORD_GUARDED_PATHS = new Set([
  '/api/auth/sign-up/email',
  '/api/auth/reset-password',
  '/api/auth/change-password',
]);

/** Routes that only exist to send an email; each answers 503 up front when this deployment cannot send one. */
const EMAIL_PATHS = new Set([
  '/api/auth/sign-in/magic-link',
  '/api/auth/send-verification-email',
  '/api/auth/request-password-reset',
]);

/** Email works with a Resend key, or without one in local dev (links are logged to the console instead). */
function emailEnabled(env: WorkerEnv, requestUrl: string): boolean {
  return Boolean(env.RESEND_API_KEY) || isLocalDev(resolveBaseURL(env, requestUrl));
}

/** Email/password sign-up requires either working email delivery or explicit verification-off (dev/tests). */
function signUpEnabled(env: WorkerEnv, requestUrl: string): boolean {
  return emailEnabled(env, requestUrl) || env.REQUIRE_EMAIL_VERIFICATION === 'false';
}

async function checkPasswordBody(request: Request, pathname: string): Promise<Response | null> {
  try {
    const raw = (await request.clone().json()) as { password?: unknown; newPassword?: unknown };
    const candidate = pathname === '/api/auth/sign-up/email' ? raw.password : raw.newPassword;
    if (typeof candidate === 'string' && !validatePasswordStrength(candidate)) {
      return json(
        {
          code: 'WEAK_PASSWORD',
          message: 'Use at least 10 characters with both letters and numbers',
        },
        400,
      );
    }
  } catch {
    // Let Better Auth handle malformed or empty JSON bodies.
  }
  return null;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/health' && request.method === 'GET') {
      try {
        await env.DB.prepare('SELECT 1').first();
        return json({ ok: true }, 200, { 'Cache-Control': 'no-store' });
      } catch {
        return json({ ok: false }, 503, { 'Cache-Control': 'no-store' });
      }
    }

    if (pathname === '/api/auth/capabilities' && request.method === 'GET') {
      return json(
        {
          enabled: Boolean(env.BETTER_AUTH_SECRET),
          google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
          turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
          email: emailEnabled(env, request.url),
          signUp: signUpEnabled(env, request.url),
        },
        200,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) {
      if (!env.BETTER_AUTH_SECRET) {
        return json(
          {
            code: 'AUTH_NOT_CONFIGURED',
            message: 'Authentication secret is not configured',
          },
          503,
        );
      }
      // Same answer for every address, before any lookup, so it says nothing about which accounts exist.
      if (request.method === 'POST' && EMAIL_PATHS.has(pathname) && !emailEnabled(env, request.url)) {
        return apiError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is not configured');
      }
      if (request.method === 'POST' && pathname === '/api/auth/sign-up/email' && !signUpEnabled(env, request.url)) {
        return apiError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is not configured');
      }
      if (request.method === 'POST' && PASSWORD_GUARDED_PATHS.has(pathname)) {
        const weak = await checkPasswordBody(request, pathname);
        if (weak) return weak;
      }
      return withRateLimitCode(await createAuth(env, request.url).handler(request));
    }

    if (isProjectsPath(pathname)) {
      return handleProjects(request, env);
    }

    if (pathname.startsWith('/api/')) {
      return apiError(404, 'NOT_FOUND', 'Not found');
    }

    return env.ASSETS.fetch(request);
  },
};
