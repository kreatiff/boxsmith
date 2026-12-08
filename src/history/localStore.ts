import type { BoxVersion } from './rules';
import type { VersionStore } from './store';

const DB_NAME = 'boxsmith';
const DB_VERSION = 1;
const STORE_NAME = 'versions';
const BY_BOX_INDEX = 'byBox';
const BY_PROJECT_INDEX = 'byProject';
const DEFAULT_ORPHAN_MAX_AGE_MS = 30 * 86_400_000;

let dbPromise: Promise<IDBDatabase> | null = null;
let openedDb: IDBDatabase | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) return Promise.reject(new Error('IndexedDB unavailable'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const store = db.objectStoreNames.contains(STORE_NAME)
        ? req.transaction!.objectStore(STORE_NAME)
        : db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      if (!store.indexNames.contains(BY_BOX_INDEX)) {
        store.createIndex(BY_BOX_INDEX, ['projectKey', 'boxId']);
      }
      if (!store.indexNames.contains(BY_PROJECT_INDEX)) {
        store.createIndex(BY_PROJECT_INDEX, 'projectKey');
      }
    };
    req.onsuccess = () => {
      openedDb = req.result;
      resolve(req.result);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });
  return dbPromise;
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function sortNewestFirst(rows: BoxVersion[]): BoxVersion[] {
  return [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export interface LocalVersionStore extends VersionStore {
  listProject(projectKey: string): Promise<BoxVersion[]>;
  removeProject(projectKey: string): Promise<void>;
  cleanupOrphans(keepProjectKeys: Set<string>, now?: number, maxAgeMs?: number): Promise<number>;
}

export const localVersionStore: LocalVersionStore = {
  async list(projectKey, boxId) {
    if (!hasIndexedDb()) return [];
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const index = tx.objectStore(STORE_NAME).index(BY_BOX_INDEX);
    const rows = (await reqPromise(index.getAll([projectKey, boxId]))) as BoxVersion[];
    await txDone(tx);
    return sortNewestFirst(rows);
  },

  async add(input) {
    const version: BoxVersion = {
      ...input,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    if (!hasIndexedDb()) return version;
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).add(version);
    await txDone(tx);
    return version;
  },

  async rename(id, label) {
    if (!hasIndexedDb()) return;
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const row = (await reqPromise(store.get(id))) as BoxVersion | undefined;
    if (row) store.put({ ...row, label });
    await txDone(tx);
  },

  async remove(ids) {
    if (!hasIndexedDb() || ids.length === 0) return;
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const id of ids) store.delete(id);
    await txDone(tx);
  },

  async removeBox(projectKey, boxId) {
    if (!hasIndexedDb()) return;
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const keys = await reqPromise(store.index(BY_BOX_INDEX).getAllKeys([projectKey, boxId]));
    for (const key of keys) store.delete(key);
    await txDone(tx);
  },

  async listProject(projectKey) {
    if (!hasIndexedDb()) return [];
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const rows = (await reqPromise(tx.objectStore(STORE_NAME).index(BY_PROJECT_INDEX).getAll(projectKey))) as BoxVersion[];
    await txDone(tx);
    return sortNewestFirst(rows);
  },

  async removeProject(projectKey) {
    if (!hasIndexedDb()) return;
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const keys = await reqPromise(store.index(BY_PROJECT_INDEX).getAllKeys(projectKey));
    for (const key of keys) store.delete(key);
    await txDone(tx);
  },

  async cleanupOrphans(keepProjectKeys, now = Date.now(), maxAgeMs = DEFAULT_ORPHAN_MAX_AGE_MS) {
    if (!hasIndexedDb()) return 0;
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const rows = (await reqPromise(store.getAll())) as BoxVersion[];
    let removed = 0;
    for (const row of rows) {
      if (keepProjectKeys.has(row.projectKey)) continue;
      const ts = Date.parse(row.createdAt);
      if (!Number.isNaN(ts) && now - ts > maxAgeMs) {
        store.delete(row.id);
        removed++;
      }
    }
    await txDone(tx);
    return removed;
  },
};

export function resetLocalDbForTests(): void {
  openedDb?.close();
  openedDb = null;
  dbPromise = null;
}
