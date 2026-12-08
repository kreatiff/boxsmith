import { createCloudVersionStore } from './cloudStore';
import { localVersionStore } from './localStore';
import type { BoxVersion } from './rules';
import { useProjectStore } from '../store/useProjectStore';

export interface VersionStore {
  list(projectKey: string, boxId: string): Promise<BoxVersion[]>;
  add(v: Omit<BoxVersion, 'id' | 'createdAt'>): Promise<BoxVersion>;
  rename(id: string, label: string): Promise<void>;
  remove(ids: string[]): Promise<void>;
  removeBox(projectKey: string, boxId: string): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Cloud store when the project is in the account (or a cloud UUID is given), otherwise IndexedDB local store. */
export function versionStore(projectKey?: string): VersionStore {
  if (projectKey) {
    return UUID_RE.test(projectKey) ? createCloudVersionStore(projectKey) : localVersionStore;
  }
  const cloud = useProjectStore.getState().cloud;
  return cloud ? createCloudVersionStore(cloud.id) : localVersionStore;
}
