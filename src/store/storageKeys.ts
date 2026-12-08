// Every localStorage key the app uses, in one place.

/** The single-box autosave of Boxsmith before projects. Read once, to turn it into a one-box project. */
export const LEGACY_AUTOSAVE_KEY = 'box-designer:v1';
/** The project autosave (zustand persist). */
export const PROJECT_AUTOSAVE_KEY = 'boxsmith:project:v1';
/** The local project a share link replaced, so it can be restored. */
export const PROJECT_BACKUP_KEY = 'boxsmith:project:previous';
/** A project saved by a newer Boxsmith, copied here before this version takes over the autosave. */
export const NEWER_PROJECT_KEY = 'boxsmith:project:newer';
