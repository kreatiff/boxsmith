import { createAuth, validatePasswordStrength } from './auth';
import type { WorkerEnv } from './env';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const PASSWORD_GUARDED_PATHS = new Set([
  '/api/auth/sign-up/email',
  '/api/auth/reset-password',
  '/api/auth/change-password',
]);

async function checkPasswordBody(request: Request): Promise<Response | null> {
  try {
    const raw = (await request.clone().json()) as { password?: unknown; newPassword?: unknown };
    const candidate = typeof raw.newPassword === 'string' ? raw.newPassword : raw.password;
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
        return json({ ok: true });
      } catch {
        return json({ ok: false }, 503);
      }
    }

    if (pathname === '/api/auth/capabilities' && request.method === 'GET') {
      return json({
        enabled: Boolean(env.BETTER_AUTH_SECRET),
        google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
      });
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
      if (request.method === 'POST' && PASSWORD_GUARDED_PATHS.has(pathname)) {
        const weak = await checkPasswordBody(request);
        if (weak) return weak;
      }
      return createAuth(env, request.url).handler(request);
    }

    if (pathname.startsWith('/api/')) {
      return json({ error: 'Not found' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
