/**
 * The fetch wrapper shared by the browser's Worker API clients: ./auth (`/api/auth/*`) and ./projects
 * (`/api/projects/*`, `/api/shared/*`).
 *
 * It never throws. Bodies are JSON both ways; error bodies are `{ code, message }` (worker/http.ts), and a response
 * without a code (a 429, or a bare 5xx from Cloudflare) gets one from `fallbackErrorCode`. No response at all gives
 * status 0 and code `NETWORK_ERROR`, with `offline` true only when fetch failed with a network error.
 */

export const CLOUD_ENABLED = import.meta.env.VITE_CLOUD_ENABLED === 'true';

export type ApiResult =
  | { ok: true; status: number; data: unknown }
  | {
      ok: false;
      status: number;
      code?: string;
      message: string;
      /** The network failed (fetch rejected with a TypeError). An abort, say, is a failure but not "offline". */
      offline: boolean;
      /** The parsed error body, for fields beyond `code` and `message` (e.g. `revision` on a 409). */
      body: unknown;
    };

/** Codes for error responses that carry none (e.g. a 429 or a bare 500 from Cloudflare or Better Auth). */
export function fallbackErrorCode(status: number): string | undefined {
  if (status === 429) return 'TOO_MANY_REQUESTS';
  if (status >= 500) return 'SERVER_ERROR';
  return undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Same-origin JSON request. `data` is the parsed body, or `{}` when it was empty or not JSON. */
export async function apiFetch(url: string, init: RequestInit = {}): Promise<ApiResult> {
  if (!CLOUD_ENABLED) {
    return { ok: false, status: 503, code: 'CLOUD_DISABLED', message: 'Cloud saving is not configured', offline: false, body: null };
  }
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { ...init, credentials: 'same-origin', headers });
    text = await res.text();
  } catch (e) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      message: e instanceof Error ? e.message : 'Network error',
      offline: e instanceof TypeError,
      body: null,
    };
  }
  const body = parseJson(text);
  if (!res.ok) {
    const fields = isRecord(body) ? body : {};
    return {
      ok: false,
      status: res.status,
      code: typeof fields.code === 'string' ? fields.code : fallbackErrorCode(res.status),
      message: typeof fields.message === 'string' ? fields.message : res.statusText || 'Request failed',
      offline: false,
      body,
    };
  }
  return { ok: true, status: res.status, data: body ?? {} };
}
