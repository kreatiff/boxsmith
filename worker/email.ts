import type { WorkerEnv } from './env';

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

/**
 * Send transactional auth email via Resend when `RESEND_API_KEY` is configured.
 * In local dev without an API key, logs the message so links can be inspected directly.
 */
export async function sendAuthEmail(env: WorkerEnv, msg: EmailMessage): Promise<void> {
  if (!env.RESEND_API_KEY) {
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
