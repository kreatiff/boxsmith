import type { WorkerEnv } from './env';

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

export type SendOptions = {
  /** True only under `wrangler dev` (see `isLocalDev` in ./origins). */
  localDev: boolean;
};

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Email delivery is not configured');
    this.name = 'EmailNotConfiguredError';
  }
}

/**
 * Send transactional auth email via Resend when `RESEND_API_KEY` is configured.
 *
 * Without a key it fails closed: the message (whose links are sign-in, reset and verification tokens) is logged only
 * in local dev, so the links can be opened from the terminal. Anywhere else it throws instead, so a deploy that is
 * missing the key never writes account-takeover links into the Workers logs.
 */
export async function sendAuthEmail(env: WorkerEnv, msg: EmailMessage, { localDev }: SendOptions): Promise<void> {
  if (!env.RESEND_API_KEY) {
    if (!localDev) throw new EmailNotConfiguredError();
    console.info(JSON.stringify({ event: 'boxsmith:dev-email', to: msg.to, subject: msg.subject, text: msg.text }));
    return;
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      from: env.EMAIL_FROM || 'Boxsmith <auth@1pod.top>',
      to: [msg.to],
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Resend failed (${res.status}): ${detail}`);
  }
}
