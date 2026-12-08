import { betterAuth } from 'better-auth';
import { captcha, magicLink } from 'better-auth/plugins';
import { sendAuthEmail } from './email';
import type { WorkerEnv } from './env';

export const TRUSTED_ORIGINS = [
  'https://boxsmith.1pod.top',
  'http://localhost:5173',
  'http://localhost:5179',
  'http://127.0.0.1:8787',
];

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
  const baseURL = env.BETTER_AUTH_URL || new URL(requestUrl).origin;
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
        await sendAuthEmail(env, { to: email, subject: 'Your Boxsmith sign-in link', ...body });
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
    trustedOrigins: TRUSTED_ORIGINS,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      requireEmailVerification: env.REQUIRE_EMAIL_VERIFICATION !== 'false',
      sendResetPassword: async ({ user, url }) => {
        const body = emailLinkBody('Reset your Boxsmith password:', 'Reset password', url);
        await sendAuthEmail(env, { to: user.email, subject: 'Reset your Boxsmith password', ...body });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        const body = emailLinkBody('Confirm your email for Boxsmith:', 'Confirm email', url);
        await sendAuthEmail(env, { to: user.email, subject: 'Confirm your Boxsmith email', ...body });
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
