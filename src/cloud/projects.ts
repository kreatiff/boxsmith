import { isNewerFormat, parseProject, type Project } from '../model/project';
import { parseParams, type BoxParams } from '../model/schema';
import { apiFetch, type ApiResult } from './http';

/**
 * Browser repository for cloud projects (`/api/projects/*`, `/api/shared/*`; see worker/projects.ts).
 *
 * Errors:
 * - `saveProject` never throws: it returns a `SaveResult` (409 → `conflict` with the server's current `revision`,
 *   no network → `offline`, anything else → `error`), because autosave branches on the reason.
 * - `loadProject` and `loadShared` return `null` when the project does not exist (or is not yours, or is no longer
 *   shared).
 * - Everything else throws a `CloudError` carrying the HTTP status (0 when no response arrived), the server's error
 *   `code` (e.g. `UNAUTHORIZED`, `PROJECT_LIMIT`, `NETWORK_ERROR`) and `offline`, which follows the same rule as
 *   `saveProject`: only a network failure (fetch rejecting with a TypeError) is offline.
 * - Success responses are checked like any other input: one without the expected fields throws `CloudError` with code
 *   `BAD_RESPONSE` (`saveProject` returns it as an `error`). A doc that `parseProject` cannot use throws `NEWER_FORMAT`
 *   (saved by a newer Boxsmith) or `INVALID_PROJECT`.
 * - `deleteProject` treats 404 as done: the project is gone either way.
 */

export type CloudSummary = {
  id: string;
  name: string;
  boxCount: number;
  updatedAt: string;
  shareId: string | null;
  firstBoxParams: BoxParams | null;
};

export type SaveResult =
  | { ok: true; revision: number }
  | {
      ok: false;
      reason: 'conflict' | 'offline' | 'error';
      message?: string;
      code?: string;
      /** HTTP status; 0 when no response arrived. */
      status?: number;
      /** On `conflict`: the revision now on the server. */
      revision?: number;
    };

export class CloudError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    /** The network failed before a response arrived (fetch rejected with a TypeError). */
    readonly offline = false,
  ) {
    super(message);
    this.name = 'CloudError';
  }
}

type Fields = Record<string, unknown>;
type Success = Extract<ApiResult, { ok: true }>;
type Failure = Extract<ApiResult, { ok: false }>;

const BAD_RESPONSE_MESSAGE = 'The server sent an unexpected response. Please try again';

const isRecord = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';
const isRevision = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isShareId = (v: unknown): v is string | null => v === null || typeof v === 'string';

const fieldsOf = (r: Success): Fields => (isRecord(r.data) ? r.data : {});
const toError = (r: Failure) => new CloudError(r.status, r.code, r.message, r.offline);
const badResponse = (r: Success) => new CloudError(r.status, 'BAD_RESPONSE', BAD_RESPONSE_MESSAGE);

function isSummary(v: unknown): v is Record<string, unknown> {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.name) &&
    typeof v.boxCount === 'number' &&
    isString(v.updatedAt) &&
    isShareId(v.shareId) &&
    (v.firstBoxParams === undefined || v.firstBoxParams === null || isRecord(v.firstBoxParams))
  );
}

/** Every doc from the server goes through parseProject, like any other untrusted input. */
function parseDoc(r: Success, doc: unknown): Project {
  const project = parseProject(doc);
  if (project) return project;
  if (isNewerFormat(doc)) {
    throw new CloudError(r.status, 'NEWER_FORMAT', 'This project was saved by a newer version of Boxsmith. Reload to update');
  }
  throw new CloudError(r.status, 'INVALID_PROJECT', 'This project could not be read');
}

const api = (path: string, init?: RequestInit) => apiFetch(`/api${path}`, init);
const jsonBody = (body: unknown) => JSON.stringify(body);
const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;

export async function listProjects(): Promise<CloudSummary[]> {
  const r = await api('/projects');
  if (!r.ok) throw toError(r);
  const { projects } = fieldsOf(r);
  if (!Array.isArray(projects) || !projects.every(isSummary)) throw badResponse(r);
  return projects.map((v) => ({
    id: v.id as string,
    name: v.name as string,
    boxCount: v.boxCount as number,
    updatedAt: v.updatedAt as string,
    shareId: v.shareId as string | null,
    firstBoxParams: isRecord(v.firstBoxParams) ? parseParams(v.firstBoxParams) : null,
  }));
}

export async function loadProject(id: string): Promise<{ project: Project; revision: number; shareId: string | null } | null> {
  const r = await api(projectPath(id));
  if (!r.ok) {
    if (r.status === 404) return null;
    throw toError(r);
  }
  const { doc, revision, shareId } = fieldsOf(r);
  if (!isRevision(revision) || !isShareId(shareId)) throw badResponse(r);
  return { project: parseDoc(r, doc), revision, shareId };
}

/** The server takes the name from the doc and generates the id. */
export async function createProject(p: Project): Promise<{ id: string; revision: number }> {
  const r = await api('/projects', { method: 'POST', body: jsonBody({ doc: p }) });
  if (!r.ok) throw toError(r);
  const { id, revision } = fieldsOf(r);
  if (!isString(id) || !id || !isRevision(revision)) throw badResponse(r);
  return { id, revision };
}

/** Browsers refuse keepalive requests whose bodies pass 64 KB (all such requests in flight together). */
export const KEEPALIVE_MAX_BYTES = 60 * 1024;

/**
 * Saves over `revision`; a newer revision on the server (another tab or device) gives `conflict`. `keepalive`: the
 * page is going away, so ask for a request that outlives it; a body too large for that goes as a normal request.
 */
export async function saveProject(id: string, p: Project, revision: number, { keepalive = false } = {}): Promise<SaveResult> {
  const body = jsonBody({ doc: p, revision });
  const outlive = keepalive && new TextEncoder().encode(body).length < KEEPALIVE_MAX_BYTES;
  const r = await api(projectPath(id), { method: 'PUT', body, ...(outlive ? { keepalive: true } : {}) });
  if (r.ok) {
    const next = fieldsOf(r).revision;
    if (isRevision(next)) return { ok: true, revision: next };
    return { ok: false, reason: 'error', code: 'BAD_RESPONSE', status: r.status, message: BAD_RESPONSE_MESSAGE };
  }
  const failure = { message: r.message, code: r.code, status: r.status };
  if (r.status === 409) {
    const current = isRecord(r.body) ? r.body.revision : undefined;
    return { ok: false, reason: 'conflict', ...failure, ...(isRevision(current) ? { revision: current } : {}) };
  }
  return { ok: false, reason: r.offline ? 'offline' : 'error', ...failure };
}

export async function deleteProject(id: string): Promise<void> {
  const r = await api(projectPath(id), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw toError(r);
}

/**
 * Turns the read-only link (`/s/<shareId>`) on or off; returns the share id when on, `null` when off.
 * While sharing stays on the share id is kept, so asking to turn it on again returns the same link. Turning sharing
 * off revokes that link for good: turning it on again afterwards issues a new share id.
 */
export async function setSharing(id: string, on: boolean): Promise<string | null> {
  const r = await api(`${projectPath(id)}/share`, { method: 'POST', body: jsonBody({ on }) });
  if (!r.ok) throw toError(r);
  const { shareId } = fieldsOf(r);
  if (on && isString(shareId) && shareId) return shareId;
  if (!on && shareId === null) return null;
  throw badResponse(r);
}

export async function loadShared(shareId: string): Promise<{ project: Project; updatedAt: string } | null> {
  const r = await api(`/shared/${encodeURIComponent(shareId)}`);
  if (!r.ok) {
    if (r.status === 404) return null;
    throw toError(r);
  }
  const { doc, updatedAt } = fieldsOf(r);
  if (!isString(updatedAt)) throw badResponse(r);
  return { project: parseDoc(r, doc), updatedAt };
}
