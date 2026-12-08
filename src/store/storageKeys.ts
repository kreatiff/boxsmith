// Every localStorage key the app uses, in one place.

/** The single-box autosave of Boxsmith before projects. Read once, to turn it into a one-box project. */
export const LEGACY_AUTOSAVE_KEY = 'box-designer:v1';
/** The project autosave (zustand persist) of the local project, the one at `/`. */
export const PROJECT_AUTOSAVE_KEY = 'boxsmith:project:v1';
/** The local project a share link replaced, so it can be restored. */
export const PROJECT_BACKUP_KEY = 'boxsmith:project:previous';
/** A project saved by a newer Boxsmith, copied here before this version takes over the autosave. */
export const NEWER_PROJECT_KEY = 'boxsmith:project:newer';

/**
 * The device copy of a cloud project (`/p/<uuid>`): `boxsmith:project:<uuid>`. One key per project, so two tabs on
 * different projects never write over each other. Removed on sign-out.
 */
const CLOUD_PROJECT_KEY = /^boxsmith:project:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const cloudProjectKey = (id: string) => `boxsmith:project:${id}`;
/** The project id of a cloud project key, or null for any other key (the local autosave, the backup, …). */
export const cloudIdFromKey = (key: string): string | null => CLOUD_PROJECT_KEY.exec(key)?.[1] ?? null;
