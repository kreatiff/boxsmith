// Every localStorage key the app uses, in one place.

/** The single-box autosave of Boxsmith before projects. Read once, to turn it into a one-box project. */
export const LEGACY_AUTOSAVE_KEY = 'box-designer:v1';
/** The project autosave (zustand persist) of the local project, the one at `/`. */
export const PROJECT_AUTOSAVE_KEY = 'boxsmith:project:v1';
/** The local project a share link replaced, so it can be restored. */
export const PROJECT_BACKUP_KEY = 'boxsmith:project:previous';
/** The version-history localId paired with PROJECT_BACKUP_KEY, so backup history is retained across cleanup. */
export const PROJECT_BACKUP_LOCAL_ID_KEY = 'boxsmith:project:previous:localId';
/** A project saved by a newer Boxsmith, copied here before this version takes over the autosave. */
export const NEWER_PROJECT_KEY = 'boxsmith:project:newer';

/**
 * The device copy of a cloud project (`/p/<uuid>`): `boxsmith:project:<uuid>`. One key per project, so two tabs on
 * different projects never write over each other. Each copy records the account it belongs to; only that account
 * ever sees it, and copies of any other account are removed (see cloud/sync).
 */
const CLOUD_PROJECT_KEY = /^boxsmith:project:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const cloudProjectKey = (id: string) => `boxsmith:project:${id}`;
/** The project id of a cloud project key, or null for any other key (the local autosave, the backup, …). */
export const cloudIdFromKey = (key: string): string | null => CLOUD_PROJECT_KEY.exec(key)?.[1] ?? null;

/**
 * What the project store uses at `/p/<uuid>` until the cloud sync knows the signed-in user owns that project's device
 * copy. Never stored: reads find nothing and writes go nowhere, so the editor holds a stand-in meanwhile.
 */
export const HELD_PROJECT_KEY = 'boxsmith:project:held';

/** Persisted layout state (docked/floating, collapsed, size, position) for the project/boxes file manager. */
export const EXPLORER_LAYOUT_KEY = 'boxsmith:explorer:v1';
