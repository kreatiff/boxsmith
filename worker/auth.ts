import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { captcha, magicLink } from 'better-auth/plugins';
import { EmailNotConfiguredError, sendAuthEmail, type EmailMessage } from './email';
import type { WorkerEnv } from './env';
import { isLocalDev, resolveBaseURL, trustedOrigins } from './origins';

/** Per IP and path, stored in D1 (`rateLimit` table, migrations/0002) so every isolate shares the counts. */
export const RATE_LIMIT = {
  enabled: true,
  storage: 'database',
  window: 60,
  max: 100,
  customRules: {
    // Session checks are reads; don't spend a rateLimit write on each one.
    '/get-session': false,
    '/sign-in/email': { window: 60, max: 5 },
    '/sign-up/email': { window: 60, max: 3 },
    '/sign-in/magic-link': { window: 60, max: 3 },
    '/request-password-reset': { window: 60, max: 3 },
    '/send-verification-email': { window: 60, max: 3 },
    '/sign-in/social': { window: 60, max: 20 },
  },
} as const;

export function validatePasswordStrength(password: string): boolean {
  return password.length >= 10 && /[A-Za-z]/.test(password) && /\d/.test(password);
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function emailLinkBody(heading: string, cta: string, url: string) {
  const safeUrl = escapeHtml(url);
  return {
    text: `${heading}\n\n${url}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>${escapeHtml(heading)}</p><p><a href="${safeUrl}">${escapeHtml(cta)}</a></p><p>If you did not request this, you can ignore this email.</p>`,
  };
}

export function createAuth(env: WorkerEnv, requestUrl: string) {
  const baseURL = resolveBaseURL(env, requestUrl);
  const localDev = isLocalDev(baseURL);
  /**
   * Backstop for a missing email key (worker/index.ts already answers the email routes with 503 up front): it becomes
   * a coded 503 instead of a bare 500. Better Auth lets this error through for the magic-link and
   * send-verification-email sends. It also awaits the password-reset send and the verification email on sign-up
   * (no `advanced.backgroundTasks.handler` is set), but catches, logs and drops their errors, so those requests still
   * succeed. No link is logged in any case.
   */
  const deliver = async (msg: EmailMessage) => {
    try {
      await sendAuthEmail(env, msg, { localDev });
    } catch (e) {
      if (e instanceof EmailNotConfiguredError) {
        throw APIError.fromStatus('SERVICE_UNAVAILABLE', { code: 'EMAIL_NOT_CONFIGURED', message: e.message });
      }
      throw e;
    }
  };
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          },
        }
      : undefined;

  const plugins = [
    magicLink({
      sendMagicLink: async ({ email, url }) => {
        const body = emailLinkBody('Sign in to Boxsmith with this link:', 'Sign in to Boxsmith', url);
        await deliver({ to: email, subject: 'Your Boxsmith sign-in link', ...body });
      },
    }),
    ...(env.TURNSTILE_SECRET_KEY
      ? [
          captcha({
            provider: 'cloudflare-turnstile',
            secretKey: env.TURNSTILE_SECRET_KEY,
            endpoints: [
              '/sign-up/email',
              '/sign-in/email',
              '/sign-in/magic-link',
              '/request-password-reset',
              '/send-verification-email',
            ],
          }),
        ]
      : []),
  ];

  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    basePath: '/api/auth',
    trustedOrigins: trustedOrigins(baseURL),
    onAPIError: { errorURL: `${baseURL}/` },
    // Better Auth only turns its limiter on when NODE_ENV is 'production', which a Worker never sets.
    rateLimit: RATE_LIMIT,
    advanced: {
      // Cloudflare sets this header to the connecting client's address; clients cannot override it.
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      // Better Auth skips origin checks when NODE_ENV is 'test'; never let the environment decide that.
      disableOriginCheck: false,
      // createAuth runs per request, so the runtime schema check would introspect D1 (sqlite_master plus
      // pragma_table_info for every table) on every request. Migrations are checked in tests instead
      // (tests/worker/auth-hardening.test.ts runs Better Auth's getMigrations against migrations/*.sql).
      database: { validateSchema: false },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      requireEmailVerification: env.REQUIRE_EMAIL_VERIFICATION !== 'false',
      sendResetPassword: async ({ user, url }) => {
        const body = emailLinkBody('Reset your Boxsmith password:', 'Reset password', url);
        await deliver({ to: user.email, subject: 'Reset your Boxsmith password', ...body });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        const body = emailLinkBody('Confirm your email for Boxsmith:', 'Confirm email', url);
        await deliver({ to: user.email, subject: 'Confirm your Boxsmith email', ...body });
      },
    },
    socialProviders: google,
    user: {
      deleteUser: {
        enabled: true,
      },
    },
    plugins,
  });
}
