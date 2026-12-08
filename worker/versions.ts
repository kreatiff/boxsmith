import { normalizeLabel, type BoxVersion, type VersionKind } from '../src/history/rules';
import { parseParams, type BoxParams } from '../src/model/schema';
import type { WorkerEnv } from './env';
import { apiError, json } from './http';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(`^${UUID}$`);
const BOX_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const BOX_VERSIONS_PATH = new RegExp(`^/api/projects/(${UUID})/boxes/([A-Za-z0-9_-]{1,64})/versions$`);
const BULK_VERSIONS_PATH = new RegExp(`^/api/projects/(${UUID})/versions/bulk$`);
const VERSION_ITEM_PATH = new RegExp(`^/api/projects/(${UUID})/versions/(${UUID})$`);
const VERSIONS_BATCH_DELETE_PATH = new RegExp(`^/api/projects/(${UUID})/versions$`);

const MAX_PARAM_BYTES = 32_768;
const MAX_NAMED_VERSIONS = 100;
const MAX_AUTO_VERSIONS = 200;
const MAX_BULK_ITEMS = 100;
const MAX_DELETE_IDS = 200;

type JsonObject = Record<string, unknown>;
type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

export type OwnerRunner = (
  request: Request,
  env: WorkerEnv,
  handler: (ownerId: string) => Promise<Response>,
) => Promise<Response>;

export type JsonObjectReader = (request: Request) => Promise<Parsed<JsonObject>>;

type VersionRow = {
  id: string;
  project_id: string;
  box_id: string;
  kind: VersionKind;
  label: string | null;
  params: string;
  created_at: string;
};

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const notFound = () => apiError(404, 'NOT_FOUND', 'Project not found');
const methodNotAllowed = (allow: string) => apiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed', { Allow: allow });

function isVersionKind(v: unknown): v is VersionKind {
  return v === 'auto' || v === 'named' || v === 'restore';
}

function toDto(row: VersionRow): BoxVersion {
  return {
    id: row.id,
    projectKey: row.project_id,
    boxId: row.box_id,
    kind: row.kind,
    label: row.label,
    params: JSON.parse(row.params) as BoxParams,
    createdAt: row.created_at,
  };
}

type ValidatedVersionInput = {
  boxId: string;
  kind: VersionKind;
  label: string | null;
  paramsJson: string;
  createdAt: string | null;
};

function validateVersionInput(
  raw: JsonObject,
  fixedBoxId?: string,
): Parsed<ValidatedVersionInput> {
  const boxId = fixedBoxId ?? raw.boxId;
  if (typeof boxId !== 'string' || !BOX_ID_RE.test(boxId)) {
    return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'boxId must be a valid box id') };
  }
  if (!isVersionKind(raw.kind)) {
    return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'kind must be auto, named, or restore') };
  }
  let label: string | null = null;
  if (raw.label !== undefined && raw.label !== null) {
    if (typeof raw.label !== 'string') {
      return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'label must be a string or null') };
    }
    const clean = normalizeLabel(raw.label);
    label = clean.length > 0 ? clean : null;
  }
  if (raw.kind === 'named' && !label) {
    return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'Named versions require a non-empty label') };
  }
  if (!isObject(raw.params)) {
    return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'params must be a JSON object') };
  }
  const paramsJson = JSON.stringify(parseParams(raw.params));
  if (new TextEncoder().encode(paramsJson).byteLength >= MAX_PARAM_BYTES) {
    return { ok: false, response: apiError(413, 'PAYLOAD_TOO_LARGE', 'Box parameters are too large to snapshot') };
  }

  let createdAt: string | null = null;
  if (raw.createdAt !== undefined && raw.createdAt !== null) {
    if (typeof raw.createdAt !== 'string') {
      return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'createdAt must be an ISO timestamp') };
    }
    const ts = Date.parse(raw.createdAt);
    if (Number.isNaN(ts)) {
      return { ok: false, response: apiError(400, 'INVALID_REQUEST', 'createdAt must be a valid ISO timestamp') };
    }
    createdAt = new Date(ts).toISOString();
  }

  return { ok: true, value: { boxId, kind: raw.kind, label, paramsJson, createdAt } };
}

async function assertOwnerProject(env: WorkerEnv, owner: string, projectId: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT id FROM projects WHERE id = ? AND owner_id = ?')
    .bind(projectId, owner)
    .first<{ id: string }>();
  return row !== null;
}

async function trimAutoVersions(env: WorkerEnv, projectId: string, boxId: string): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM box_versions
     WHERE id IN (
       SELECT id FROM box_versions
       WHERE project_id = ? AND box_id = ? AND kind IN ('auto', 'restore')
       ORDER BY created_at DESC, rowid DESC
       LIMIT -1 OFFSET ?
     )`,
  )
    .bind(projectId, boxId, MAX_AUTO_VERSIONS)
    .run();
}

async function listBoxVersions(env: WorkerEnv, owner: string, projectId: string, boxId: string): Promise<Response> {
  if (!(await assertOwnerProject(env, owner, projectId))) return notFound();
  const { results } = await env.DB.prepare(
    `SELECT id, project_id, box_id, kind, label, params, created_at
     FROM box_versions
     WHERE project_id = ? AND box_id = ?
     ORDER BY created_at DESC, rowid DESC`,
  )
    .bind(projectId, boxId)
    .all<VersionRow>();
  return json({ versions: results.map(toDto) });
}

async function addBoxVersion(
  request: Request,
  env: WorkerEnv,
  owner: string,
  projectId: string,
  boxId: string,
  readJsonObject: JsonObjectReader,
): Promise<Response> {
  if (!(await assertOwnerProject(env, owner, projectId))) return notFound();
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;
  const parsed = validateVersionInput(body.value, boxId);
  if (!parsed.ok) return parsed.response;

  const { kind, label, paramsJson, createdAt } = parsed.value;
  if (kind === 'named') {
    const count = await env.DB.prepare(
      `SELECT count(*) AS n FROM box_versions WHERE project_id = ? AND box_id = ? AND kind = 'named'`,
    )
      .bind(projectId, boxId)
      .first<number>('n');
    if ((count ?? 0) >= MAX_NAMED_VERSIONS) {
      return apiError(409, 'VERSION_LIMIT', `You have reached the limit of ${MAX_NAMED_VERSIONS} named versions for this box`);
    }
  }

  const id = crypto.randomUUID();
  const row = createdAt
    ? await env.DB.prepare(
        `INSERT INTO box_versions (id, project_id, box_id, kind, label, params, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING id, project_id, box_id, kind, label, params, created_at`,
      )
        .bind(id, projectId, boxId, kind, label, paramsJson, createdAt)
        .first<VersionRow>()
    : await env.DB.prepare(
        `INSERT INTO box_versions (id, project_id, box_id, kind, label, params)
         VALUES (?, ?, ?, ?, ?, ?)
         RETURNING id, project_id, box_id, kind, label, params, created_at`,
      )
        .bind(id, projectId, boxId, kind, label, paramsJson)
        .first<VersionRow>();

  if (!row) throw new Error('INSERT into box_versions returned no row');
  if (kind !== 'named') await trimAutoVersions(env, projectId, boxId);
  return json({ version: toDto(row) }, 201);
}

async function bulkAddVersions(
  request: Request,
  env: WorkerEnv,
  owner: string,
  projectId: string,
  readJsonObject: JsonObjectReader,
): Promise<Response> {
  if (!(await assertOwnerProject(env, owner, projectId))) return notFound();
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;
  const rawList = body.value.versions;
  if (!Array.isArray(rawList) || rawList.length === 0 || rawList.length > MAX_BULK_ITEMS) {
    return apiError(400, 'INVALID_REQUEST', `versions must be an array of 1 to ${MAX_BULK_ITEMS} items`);
  }

  const parsedItems: ValidatedVersionInput[] = [];
  for (const item of rawList) {
    if (!isObject(item)) return apiError(400, 'INVALID_REQUEST', 'Each version must be a JSON object');
    const v = validateVersionInput(item);
    if (!v.ok) return v.response;
    parsedItems.push(v.value);
  }

  const { results: namedCounts } = await env.DB.prepare(
    `SELECT box_id AS boxId, count(*) AS n
     FROM box_versions
     WHERE project_id = ? AND kind = 'named'
     GROUP BY box_id`,
  )
    .bind(projectId)
    .all<{ boxId: string; n: number }>();

  const namedUsed = new Map(namedCounts.map((r) => [r.boxId, r.n]));
  const statements: D1PreparedStatement[] = [];
  const autoTouched = new Set<string>();

  for (const item of parsedItems) {
    if (item.kind === 'named') {
      const current = namedUsed.get(item.boxId) ?? 0;
      if (current >= MAX_NAMED_VERSIONS) continue;
      namedUsed.set(item.boxId, current + 1);
    } else {
      autoTouched.add(item.boxId);
    }
    const id = crypto.randomUUID();
    if (item.createdAt) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO box_versions (id, project_id, box_id, kind, label, params, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(id, projectId, item.boxId, item.kind, item.label, item.paramsJson, item.createdAt),
      );
    } else {
      statements.push(
        env.DB.prepare(
          `INSERT INTO box_versions (id, project_id, box_id, kind, label, params)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).bind(id, projectId, item.boxId, item.kind, item.label, item.paramsJson),
      );
    }
  }

  if (statements.length > 0) await env.DB.batch(statements);
  for (const boxId of autoTouched) await trimAutoVersions(env, projectId, boxId);
  return json({ inserted: statements.length }, 201);
}

async function renameVersion(
  request: Request,
  env: WorkerEnv,
  owner: string,
  projectId: string,
  versionId: string,
  readJsonObject: JsonObjectReader,
): Promise<Response> {
  if (!(await assertOwnerProject(env, owner, projectId))) return notFound();
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;

  const keys = Object.keys(body.value);
  if (keys.some((k) => k !== 'label') || typeof body.value.label !== 'string') {
    return apiError(400, 'INVALID_REQUEST', 'Only a string label may be updated');
  }
  const clean = normalizeLabel(body.value.label);
  if (!clean) return apiError(400, 'INVALID_REQUEST', 'Version name cannot be empty');

  const row = await env.DB.prepare(
    `UPDATE box_versions SET label = ?
     WHERE id = ? AND project_id = ?
     RETURNING id, label`,
  )
    .bind(clean, versionId, projectId)
    .first<{ id: string; label: string }>();

  if (!row) return apiError(404, 'NOT_FOUND', 'Version not found');
  return json({ id: row.id, label: row.label });
}

async function deleteVersionsBatch(
  request: Request,
  env: WorkerEnv,
  owner: string,
  projectId: string,
  readJsonObject: JsonObjectReader,
): Promise<Response> {
  if (!(await assertOwnerProject(env, owner, projectId))) return notFound();
  const body = await readJsonObject(request);
  if (!body.ok) return body.response;

  const { ids } = body.value;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_DELETE_IDS) {
    return apiError(400, 'INVALID_REQUEST', `ids must be an array of 1 to ${MAX_DELETE_IDS} version ids`);
  }
  for (const id of ids) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      return apiError(400, 'INVALID_REQUEST', 'Every version id must be a UUID');
    }
  }

  const placeholders = ids.map(() => '?').join(', ');
  await env.DB.prepare(`DELETE FROM box_versions WHERE project_id = ? AND id IN (${placeholders})`)
    .bind(projectId, ...ids)
    .run();
  return new Response(null, { status: 204 });
}

async function deleteBoxVersions(env: WorkerEnv, owner: string, projectId: string, boxId: string): Promise<Response> {
  if (!(await assertOwnerProject(env, owner, projectId))) return notFound();
  await env.DB.prepare('DELETE FROM box_versions WHERE project_id = ? AND box_id = ?')
    .bind(projectId, boxId)
    .run();
  return new Response(null, { status: 204 });
}

export async function handleVersionsRoute(
  request: Request,
  env: WorkerEnv,
  pathname: string,
  method: string,
  withOwner: OwnerRunner,
  readJsonObject: JsonObjectReader,
): Promise<Response | null> {
  let m: RegExpExecArray | null;

  if ((m = BOX_VERSIONS_PATH.exec(pathname))) {
    const [, projectId, boxId] = m;
    if (method === 'GET') return withOwner(request, env, (owner) => listBoxVersions(env, owner, projectId, boxId));
    if (method === 'POST') return withOwner(request, env, (owner) => addBoxVersion(request, env, owner, projectId, boxId, readJsonObject));
    if (method === 'DELETE') return withOwner(request, env, (owner) => deleteBoxVersions(env, owner, projectId, boxId));
    return methodNotAllowed('GET, POST, DELETE');
  }

  if ((m = BULK_VERSIONS_PATH.exec(pathname))) {
    const [, projectId] = m;
    if (method === 'POST') return withOwner(request, env, (owner) => bulkAddVersions(request, env, owner, projectId, readJsonObject));
    return methodNotAllowed('POST');
  }

  if ((m = VERSION_ITEM_PATH.exec(pathname))) {
    const [, projectId, versionId] = m;
    if (method === 'PATCH') return withOwner(request, env, (owner) => renameVersion(request, env, owner, projectId, versionId, readJsonObject));
    return methodNotAllowed('PATCH');
  }

  if ((m = VERSIONS_BATCH_DELETE_PATH.exec(pathname))) {
    const [, projectId] = m;
    if (method === 'DELETE') return withOwner(request, env, (owner) => deleteVersionsBatch(request, env, owner, projectId, readJsonObject));
    return methodNotAllowed('DELETE');
  }

  return null;
}
