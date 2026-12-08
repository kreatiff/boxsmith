import { parseProject } from '../src/model/project';
import { createAuth } from './auth';
import type { WorkerEnv } from './env';
import { apiError, json } from './http';
import { isTrustedOrigin, resolveBaseURL } from './origins';
import { handleVersionsRoute } from './versions';

/**
 * Owner-scoped project API (`/api/projects/*`) and the public shared read (`/api/shared/:shareId`).
 *
 * - Every owner route needs a Better Auth session (401 otherwise) and every query filters by `owner_id`, so another
 *   user's project id behaves exactly like one that does not exist (404).
 * - POST, PUT and DELETE also need a trusted `Origin` (403 otherwise), on top of the SameSite=Lax session cookie.
 * - Writes run the shared `parseProject` and store its output, so stored docs are always valid and never newer than
 *   this code. The `name` column is the parsed doc's name; clients send `{ doc }` (plus `revision` on PUT) only.
 * - Ids and share ids are server-generated UUIDs; paths with anything else are 404 without touching D1.
 * - Errors are JSON `{ code, message }`; every response is `Cache-Control: no-store`.
 */

/** Request bodies above this are refused with 413 before they are parsed. */
export const MAX_BODY_BYTES = 300 * 1024;
/** Mirrors the `doc` CHECK in migrations/0001_init.sql (`length(CAST(doc AS BLOB)) < 262144`). */
const MAX_DOC_BYTES = 262_144;
/** Message of the `projects_limit` trigger in migrations/0001_init.sql. */
const PROJECT_LIMIT_MESSAGE = 'reached the limit of 500 projects';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PROJECT_PATH = new RegExp(`^/api/projects/(${UUID})$`);
const SHARE_PATH = new RegExp(`^/api/projects/(${UUID})/share$`);
const SHARED_PATH = new RegExp(`^/api/shared/(${UUID})$`);
const STATE_CHANGING = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

type JsonObject = Record<string, unknown>;
type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

type ProjectRow = { id: string; name: string; doc: string; revision: number; share_id: string | null; updated_at: string };

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

const notFound = () => apiError(404, 'NOT_FOUND', 'Project not found');
const methodNotAllowed = (allow: string) => apiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed', { Allow: allow });
const tooLarge = () => apiError(413, 'PAYLOAD_TOO_LARGE', 'That project is too large to save');

export function isProjectsPath(pathname: string): boolean {
  return pathname === '/api/projects' || pathname.startsWith('/api/projects/') || pathname.startsWith('/api/shared/');
}

export async function handleProjects(request: Request, env: WorkerEnv): Promise<Response> {
  let res: Response;
  try {
    res = await route(request, env);
  } catch (e) {
    // Messages only: never log request bodies (project docs).
    console.error(JSON.stringify({ event: 'boxsmith:projects-error', message: e instanceof Error ? e.message : String(e) }));
    res = apiError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again');
  }
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

async function route(request: Request, env: WorkerEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  const { method } = request;
  let m: RegExpExecArray | null;

  if ((m = SHARED_PATH.exec(pathname))) {
    return method === 'GET' ? getShared(env, m[1]) : methodNotAllowed('GET');
  }
  if (pathname === '/api/projects') {
    if (method === 'GET') return withOwner(request, env, (owner) => listProjects(env, owner));
    if (method === 'POST') return withOwner(request, env, (owner) => createProject(request, env, owner));
    return methodNotAllowed('GET, POST');
  }
  if ((m = PROJECT_PATH.exec(pathname))) {
    const id = m[1];
    if (method === 'GET') return withOwner(request, env, (owner) => getProject(env, owner, id));
    if (method === 'PUT') return withOwner(request, env, (owner) => updateProject(request, env, owner, id));
    if (method === 'DELETE') return withOwner(request, env, (owner) => deleteProject(env, owner, id));
    return methodNotAllowed('GET, PUT, DELETE');
  }
  if ((m = SHARE_PATH.exec(pathname))) {
    const id = m[1];
    return method === 'POST' ? withOwner(request, env, (owner) => setSharing(request, env, owner, id)) : methodNotAllowed('POST');
  }
  const versionRes = await handleVersionsRoute(request, env, pathname, method, withOwner, readJsonObject);
  if (versionRes) return versionRes;
  return apiError(404, 'NOT_FOUND', 'Not found');
}

async function withOwner(
  request: Request,
  env: WorkerEnv,
  handler: (ownerId: string) => Promise<Response>,
): Promise<Response> {
  if (STATE_CHANGING.has(request.method) && !isTrustedOrigin(request.headers.get('Origin'), resolveBaseURL(env, request.url))) {
    return apiError(403, 'INVALID_ORIGIN', 'Request origin is not allowed');
  }
  if (!env.BETTER_AUTH_SECRET) {
    return apiError(503, 'AUTH_NOT_CONFIGURED', 'Authentication secret is not configured');
  }
  // Read-only: a project call never extends the session or sets a cookie (GET /api/auth/get-session does that).
  const session = await createAuth(env, request.url).api.getSession({
    headers: request.headers,
    query: { disableRefresh: true },
  });
  if (!session) return apiError(401, 'UNAUTHORIZED', 'Sign in to use cloud projects');
  return handler(session.user.id);
}

/** Reads at most MAX_BODY_BYTES (checking Content-Length first, then the bytes actually sent) and parses JSON. */
async function readJsonObject(request: Request): Promise<Parsed<JsonObject>> {
  const declared = Number(request.headers.get('Content-Length') ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, response: tooLarge() };

  const bytes = await readCapped(request.body, MAX_BODY_BYTES);
  if (!bytes) return { ok: false, response: tooLarge() };
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { ok: false, response: apiError(400, 'INVALID_JSON', 'Request body is not valid JSON') };
  }
  if (!isObject(value)) return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'Expected a JSON object') };
  return { ok: true, value };
}

async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const invalidProject = (): Parsed<never> => ({
  ok: false,
  response: apiError(400, 'INVALID_PROJECT', 'Not a Boxsmith project, or one saved by a newer version of Boxsmith'),
});

/**
 * Runs `parseProject` on the body's `doc`; the stored text is the parsed project, never the client's JSON.
 * `parseProject` also takes legacy single-box files and repairs what it can (any object without `boxes`, even `{}`,
 * becomes a default project). That suits file import, not the API: clients send the current format, so a doc must be
 * an object with a `boxes` array before it gets that far.
 */
function parseDoc(body: JsonObject): Parsed<{ name: string; doc: string }> {
  const raw = body.doc;
  if (!isObject(raw) || !Array.isArray(raw.boxes)) return invalidProject();
  const project = parseProject(raw);
  if (!project) return invalidProject();
  const doc = JSON.stringify(project);
  if (new TextEncoder().encode(doc).byteLength >= MAX_DOC_BYTES) return { ok: false, response: tooLarge() };
  return { ok: true, value: { name: project.name, doc } };
}

function isProjectLimitError(e: unknown): boolean {
  for (let err: unknown = e; err instanceof Error; err = err.cause) {
    if (err.message.includes(PROJECT_LIMIT_MESSAGE)) return true;
  }
  return false;
}

async function listProjects(env: WorkerEnv, owner: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, name, box_count AS boxCount, updated_at AS updatedAt, share_id AS shareId,
            json_extract(doc, '$.boxes[0].params') AS firstBoxParams
     FROM projects WHERE owner_id = ? ORDER BY updated_at DESC`,
  )
    .bind(owner)
    .all<{ id: string; name: string; boxCount: number; updatedAt: string; shareId: string | null; firstBoxParams: string | null }>();

  const projects = results.map(({ firstBoxParams, ...rest }) => {
    let parsed: unknown = null;
    if (typeof firstBoxParams === 'string') {
      try {
        parsed = JSON.parse(firstBoxParams);
      } catch {
        parsed = null;
      }
    }
    return { ...rest, firstBoxParams: parsed };
  });
  return json({ projects });
}

async function getProject(env: WorkerEnv, owner: string, id: string): Promise<Response> {
  const row = await env.DB.prepare(
    'SELECT id, name, doc, revision, share_id, updated_at FROM projects WHERE id = ? AND owner_id = ?',
  )
    .bind(id, owner)
    .first<ProjectRow>();
  if (!row) return notFound();
  return json({
    id: row.id,
    name: row.name,
    doc: JSON.parse(row.doc),
    revision: row.revision,
    shareId: row.share_id,
    updatedAt: row.updated_at,
  });
}

async function createProject(request: Request, env: WorkerEnv, owner: string): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;
  const parsed = parseDoc(body.value);
  if (!parsed.ok) return parsed.response;

  const id = crypto.randomUUID();
  try {
    const row = await env.DB.prepare(
      'INSERT INTO projects (id, owner_id, name, doc) VALUES (?, ?, ?, ?) RETURNING revision, updated_at',
    )
      .bind(id, owner, parsed.value.name, parsed.value.doc)
      .first<{ revision: number; updated_at: string }>();
    if (!row) throw new Error('INSERT returned no row');
    return json({ id, revision: row.revision, updatedAt: row.updated_at }, 201);
  } catch (e) {
    if (isProjectLimitError(e)) {
      return apiError(409, 'PROJECT_LIMIT', 'You have reached the limit of 500 projects. Delete some to make room');
    }
    throw e;
  }
}

async function updateProject(request: Request, env: WorkerEnv, owner: string, id: string): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;
  const { revision } = body.value;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    return apiError(400, 'INVALID_REQUEST', 'revision must be a positive integer');
  }
  const parsed = parseDoc(body.value);
  if (!parsed.ok) return parsed.response;

  const row = await env.DB.prepare(
    `UPDATE projects SET name = ?, doc = ?, revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ? AND owner_id = ? AND revision = ? RETURNING revision, updated_at`,
  )
    .bind(parsed.value.name, parsed.value.doc, id, owner, revision)
    .first<{ revision: number; updated_at: string }>();
  if (row) return json({ revision: row.revision, updatedAt: row.updated_at });

  const current = await env.DB.prepare('SELECT revision FROM projects WHERE id = ? AND owner_id = ?')
    .bind(id, owner)
    .first<number>('revision');
  if (current === null) return notFound();
  return json({ code: 'CONFLICT', message: 'This project was changed somewhere else', revision: current }, 409);
}

async function deleteProject(env: WorkerEnv, owner: string, id: string): Promise<Response> {
  const row = await env.DB.prepare('DELETE FROM projects WHERE id = ? AND owner_id = ? RETURNING id').bind(id, owner).first();
  return row ? new Response(null, { status: 204 }) : notFound();
}

/** `{ on: true }` keeps an existing share id (links stay valid); `{ on: false }` clears it, so old links stop working. */
async function setSharing(request: Request, env: WorkerEnv, owner: string, id: string): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;
  const { on } = body.value;
  if (typeof on !== 'boolean') return apiError(400, 'INVALID_REQUEST', 'on must be true or false');

  const statement = on
    ? env.DB.prepare(
        'UPDATE projects SET share_id = COALESCE(share_id, ?) WHERE id = ? AND owner_id = ? RETURNING share_id',
      ).bind(crypto.randomUUID(), id, owner)
    : env.DB.prepare('UPDATE projects SET share_id = NULL WHERE id = ? AND owner_id = ? RETURNING share_id').bind(id, owner);
  const row = await statement.first<{ share_id: string | null }>();
  if (!row) return notFound();
  return json({ shareId: row.share_id });
}

/** Public: name, doc and time only; never the owner, revision or project id. */
async function getShared(env: WorkerEnv, shareId: string): Promise<Response> {
  const row = await env.DB.prepare('SELECT name, doc, updated_at FROM projects WHERE share_id = ?')
    .bind(shareId)
    .first<Pick<ProjectRow, 'name' | 'doc' | 'updated_at'>>();
  if (!row) return apiError(404, 'NOT_FOUND', 'This project is not shared');
  return json({ name: row.name, doc: JSON.parse(row.doc), updatedAt: row.updated_at });
}
