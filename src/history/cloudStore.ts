import { apiFetch, type ApiResult } from '../cloud/http';
import { CloudError } from '../cloud/projects';
import { localVersionStore } from './localStore';
import type { BoxVersion } from './rules';
import type { VersionStore } from './store';

const BULK_CHUNK_SIZE = 100;

function fail(res: Extract<ApiResult, { ok: false }>): never {
  throw new CloudError(res.status, res.code, res.message, res.offline);
}

export function createCloudVersionStore(projectId: string): VersionStore {
  return {
    async list(projectKey, boxId) {
      const pid = projectKey || projectId;
      const res = await apiFetch(`/api/projects/${pid}/boxes/${encodeURIComponent(boxId)}/versions`);
      if (!res.ok) fail(res);
      return ((res.data as { versions?: BoxVersion[] }).versions ?? []).slice();
    },

    async add(input) {
      const pid = input.projectKey || projectId;
      const res = await apiFetch(`/api/projects/${pid}/boxes/${encodeURIComponent(input.boxId)}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          kind: input.kind,
          label: input.label,
          params: input.params,
        }),
      });
      if (!res.ok) fail(res);
      return (res.data as { version: BoxVersion }).version;
    },

    async rename(id, label) {
      const res = await apiFetch(`/api/projects/${projectId}/versions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ label }),
      });
      if (!res.ok) fail(res);
    },

    async remove(ids) {
      if (ids.length === 0) return;
      const res = await apiFetch(`/api/projects/${projectId}/versions`, {
        method: 'DELETE',
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) fail(res);
    },

    async removeBox(projectKey, boxId) {
      const pid = projectKey || projectId;
      const res = await apiFetch(`/api/projects/${pid}/boxes/${encodeURIComponent(boxId)}/versions`, {
        method: 'DELETE',
      });
      if (!res.ok) fail(res);
    },
  };
}

export async function bulkUploadVersions(projectId: string, versions: BoxVersion[]): Promise<void> {
  for (let i = 0; i < versions.length; i += BULK_CHUNK_SIZE) {
    const chunk = versions.slice(i, i + BULK_CHUNK_SIZE).map((v) => ({
      boxId: v.boxId,
      kind: v.kind,
      label: v.label,
      params: v.params,
      createdAt: v.createdAt,
    }));
    const res = await apiFetch(`/api/projects/${projectId}/versions/bulk`, {
      method: 'POST',
      body: JSON.stringify({ versions: chunk }),
    });
    if (!res.ok) fail(res);
  }
}

export async function uploadLocalVersionsToCloud(localProjectKey: string, cloudProjectId: string): Promise<void> {
  const versions = await localVersionStore.listProject(localProjectKey);
  if (versions.length === 0) return;
  // Chronological upload ensures any trimming keeps the newest rows cleanly.
  await bulkUploadVersions(cloudProjectId, [...versions].reverse());
  await localVersionStore.removeProject(localProjectKey);
}
