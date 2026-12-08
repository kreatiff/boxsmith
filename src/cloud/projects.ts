import { isNewerFormat, parseProject, type Project } from '../model/project';
import { CLOUD_ENABLED, fallbackErrorCode } from './auth';

/**
 * Browser repository for cloud projects (`/api/projects/*`, `/api/shared/*`; see worker/projects.ts).
 *
 * Errors:
 * - `saveProject` never throws: it returns a `SaveResult` (409 → `conflict`, fetch rejecting with a TypeError →
 *   `offline`, anything else → `error`), because autosave branches on the reason.
 * - `loadProject` and `loadShared` return `null` when the project does not exist (or is not yours, or is no longer
 *   shared).
 * - Everything else throws a `CloudError` carrying the HTTP status (0 when the request never reached the server) and
 *   the server's error `code`, e.g. `UNAUTHORIZED`, `PROJECT_LIMIT`, `NETWORK_ERROR`. A doc that `parseProject`
 *   cannot use throws `CloudError` with code `NEWER_FORMAT` (saved by a newer Boxsmith) or `INVALID_PROJECT`.
 * - `deleteProject` treats 404 as done: the project is gone either way.
 */

export type CloudSummary = { id: string; name: string; box_count: number; updated_at: string; share_id: string | null };

export type SaveResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'conflict' | 'offline' | 'error'; message?: string };

export class CloudError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'CloudError';
  }

  /** The request never reached the server (no connection). */
  get offline(): boolean {
    return this.status === 0;
  }
}

type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code?: string; message: string; offline: boolean };

async function request<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  if (!CLOUD_ENABLED) {
    return { ok: false, status: 503, code: 'CLOUD_DISABLED', message: 'Cloud saving is not configured', offline: false };
  }
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  let res: Response;
  let text: string;
  try {
    res = await fetch(`/api${path}`, { ...init, credentials: 'same-origin', headers });
    text = await res.text();
  } catch (e) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      message: e instanceof Error ? e.message : 'Network error',
      // fetch rejects with a TypeError when the network fails; anything else (an abort, say) is not "offline".
      offline: e instanceof TypeError,
    };
  }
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
      offline: false,
    };
  }
  return { ok: true, status: res.status, data: (parsed ?? {}) as T };
}

function toError(r: Extract<ApiResult<unknown>, { ok: false }>): CloudError {
  return new CloudError(r.status, r.code, r.message);
}

/** Every doc from the server goes through parseProject, like any other untrusted input. */
function parseDoc(doc: unknown): Project {
  const project = parseProject(doc);
  if (project) return project;
  if (isNewerFormat(doc)) {
    throw new CloudError(200, 'NEWER_FORMAT', 'This project was saved by a newer version of Boxsmith. Reload to update');
  }
  throw new CloudError(200, 'INVALID_PROJECT', 'This project could not be read');
}

const jsonBody = (body: unknown) => JSON.stringify(body);
const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;

export async function listProjects(): Promise<CloudSummary[]> {
  const r = await request<{ projects?: CloudSummary[] }>('/projects');
  if (!r.ok) throw toError(r);
  return Array.isArray(r.data.projects) ? r.data.projects : [];
}

export async function loadProject(id: string): Promise<{ project: Project; revision: number; shareId: string | null } | null> {
  const r = await request<{ doc: unknown; revision: number; shareId: string | null }>(projectPath(id));
  if (!r.ok) {
    if (r.status === 404) return null;
    throw toError(r);
  }
  return { project: parseDoc(r.data.doc), revision: r.data.revision, shareId: r.data.shareId ?? null };
}

/** The server takes the name from the doc and generates the id. */
export async function createProject(p: Project): Promise<{ id: string; revision: number }> {
  const r = await request<{ id: string; revision: number }>('/projects', { method: 'POST', body: jsonBody({ doc: p }) });
  if (!r.ok) throw toError(r);
  return { id: r.data.id, revision: r.data.revision };
}

/** Saves over `revision`; a newer revision on the server (another tab or device) gives `conflict`. */
export async function saveProject(id: string, p: Project, revision: number): Promise<SaveResult> {
  const r = await request<{ revision: number }>(projectPath(id), {
    method: 'PUT',
    body: jsonBody({ doc: p, revision }),
  });
  if (r.ok) return { ok: true, revision: r.data.revision };
  if (r.status === 409) return { ok: false, reason: 'conflict', message: r.message };
  if (r.offline) return { ok: false, reason: 'offline', message: r.message };
  return { ok: false, reason: 'error', message: r.message };
}

export async function deleteProject(id: string): Promise<void> {
  const r = await request<unknown>(projectPath(id), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw toError(r);
}

/** Returns the share id (`/s/<shareId>`) when on, `null` when off. Turning sharing on again keeps the same id. */
export async function setSharing(id: string, on: boolean): Promise<string | null> {
  const r = await request<{ shareId: string | null }>(`${projectPath(id)}/share`, {
    method: 'POST',
    body: jsonBody({ on }),
  });
  if (!r.ok) throw toError(r);
  return r.data.shareId ?? null;
}

export async function loadShared(shareId: string): Promise<{ project: Project; updatedAt: string } | null> {
  const r = await request<{ doc: unknown; updatedAt: string }>(`/shared/${encodeURIComponent(shareId)}`);
  if (!r.ok) {
    if (r.status === 404) return null;
    throw toError(r);
  }
  return { project: parseDoc(r.data.doc), updatedAt: r.data.updatedAt };
}
