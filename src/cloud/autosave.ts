import type { SaveResult } from './projects';

/**
 * When to save a cloud project, and what to do when a save fails. Pure timing and state: what is saved, and how, is
 * the injected `save` (see ./sync), so this runs the same under fake timers in tests.
 *
 * - Saves 1.5 s after the last edit, and at most 10 s after the first unsaved one.
 * - One save at a time. An edit made while a save runs is saved by another save afterwards.
 * - Saves at once when the page is hidden, asking for a request that outlives the page (`keepalive`).
 * - Offline, or any error the server may get over: retries after 2, 4, 8, … up to 60 s, and at once when the browser
 *   comes back online. Edits in the meantime wait for the retry.
 * - Too large (413, or a doc the server will not take): stops retrying; the next edit tries again, since it may fix it.
 * - Conflict, signed out, project gone: stops for good. Edits are still counted, and whoever resolves it starts a new
 *   engine.
 *
 * Every edit has already been written to the device copy before the engine hears of it, so nothing here can lose work.
 */

export type FailureKind = 'conflict' | 'offline' | 'signed-out' | 'missing' | 'too-large' | 'error';

export type AutosaveStatus =
  | { kind: 'saved' }
  /** Edits are waiting for the debounce. */
  | { kind: 'pending' }
  | { kind: 'saving' }
  | { kind: 'offline'; retryInMs: number }
  | { kind: 'error'; retryInMs: number; message?: string }
  | { kind: 'too-large' }
  | { kind: 'conflict'; revision?: number }
  | { kind: 'signed-out' }
  | { kind: 'missing' };

export type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
};

export type AutosaveOptions = {
  /**
   * Saves the project as it is now. Should not throw; a throw counts as an `error`. `keepalive`: the page is being
   * hidden (and may be closed), so the request should outlive it.
   */
  save: (how: { keepalive: boolean }) => Promise<SaveResult>;
  onStatus: (status: AutosaveStatus) => void;
  timers?: Timers;
  /** Calls `fn` when the browser comes back online; returns an unsubscribe. */
  onOnline?: (fn: () => void) => () => void;
  /** Calls `fn` when the page is hidden (`visibilitychange` → hidden); returns an unsubscribe. */
  onHidden?: (fn: () => void) => () => void;
  /** Start with unsaved edits (a device copy with changes the cloud lacks) and save them at once. */
  dirty?: boolean;
};

export type Autosave = {
  /** The project changed. */
  edit: () => void;
  /** Saves now if anything is unsaved and saving is not stopped; resolves once no save is running. */
  flush: () => Promise<void>;
  /** Edits are waiting or a save is running. */
  hasUnsaved: () => boolean;
  dispose: () => void;
};

export const DEBOUNCE_MS = 1_500;
export const MAX_WAIT_MS = 10_000;
/** 2, 4, 8, 16, 32, then 60 s. */
export const retryDelay = (attempt: number) => Math.min(60_000, 2_000 * 2 ** attempt);

export function failureKind(r: Extract<SaveResult, { ok: false }>): FailureKind {
  if (r.reason === 'conflict') return 'conflict';
  if (r.reason === 'offline') return 'offline';
  if (r.status === 401) return 'signed-out';
  if (r.status === 404) return 'missing';
  if (r.status === 413 || r.code === 'INVALID_PROJECT') return 'too-large';
  return 'error';
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export function createAutosave(opts: AutosaveOptions): Autosave {
  const timers = opts.timers ?? realTimers;
  /** Edits not yet part of a save. */
  let dirty = false;
  let firstEditAt: number | null = null;
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  /** Waiting out a backoff after `offline` / `error`. */
  let retrying = false;
  let attempt = 0;
  let tooLarge = false;
  /** Conflict, signed out or missing: saving has stopped. */
  let stopped = false;
  let disposed = false;

  const emit = (s: AutosaveStatus) => {
    if (!disposed) opts.onStatus(s);
  };
  const clearTimer = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    clearTimer();
    const now = timers.now();
    const due = Math.min(now + DEBOUNCE_MS, (firstEditAt ?? now) + MAX_WAIT_MS);
    timer = timers.setTimeout(() => run(), Math.max(0, due - now));
  };

  function run(keepalive = false) {
    clearTimer();
    if (disposed || stopped || inFlight || !dirty) return;
    dirty = false;
    firstEditAt = null;
    emit({ kind: 'saving' });
    inFlight = (async () => {
      let r: SaveResult;
      try {
        r = await opts.save({ keepalive });
      } catch (e) {
        r = { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
      }
      inFlight = null;
      if (disposed) return;
      if (r.ok) {
        retrying = false;
        attempt = 0;
        tooLarge = false;
        if (dirty) {
          // Edited while saving: those edits get their own save.
          schedule();
          emit({ kind: 'pending' });
        } else {
          emit({ kind: 'saved' });
        }
        return;
      }
      // Nothing from this save reached the cloud.
      dirty = true;
      firstEditAt ??= timers.now();
      const kind = failureKind(r);
      clearTimer();
      retrying = kind === 'offline' || kind === 'error';
      if (kind === 'offline' || kind === 'error') {
        const retryInMs = retryDelay(attempt++);
        timer = timers.setTimeout(() => run(), retryInMs);
        emit(kind === 'offline' ? { kind, retryInMs } : { kind, retryInMs, message: r.message });
      } else if (kind === 'too-large') {
        tooLarge = true;
        emit({ kind });
      } else {
        stopped = true;
        emit(kind === 'conflict' ? { kind, revision: r.revision } : { kind });
      }
    })();
  }

  const unsubscribe = [
    opts.onOnline?.(() => {
      if (retrying && !inFlight) run();
    }),
    opts.onHidden?.(() => {
      if (!tooLarge) run(true);
    }),
  ];

  if (opts.dirty) {
    dirty = true;
    firstEditAt = timers.now();
    run();
  } else {
    emit({ kind: 'saved' });
  }

  return {
    edit() {
      if (disposed) return;
      dirty = true;
      firstEditAt ??= timers.now();
      // Stopped: counted, never saved here. Saving or backing off: the save or retry already due picks it up.
      if (stopped || inFlight || retrying) return;
      tooLarge = false;
      schedule();
      emit({ kind: 'pending' });
    },
    async flush() {
      // Twice at most: the save running now, then one for edits made while it ran.
      for (let i = 0; i < 2; i++) {
        if (inFlight) await inFlight;
        if (disposed || stopped || tooLarge || retrying || !dirty) return;
        run();
        if (inFlight) await inFlight;
        if (retrying) return;
      }
    },
    hasUnsaved: () => dirty || inFlight !== null,
    dispose() {
      disposed = true;
      clearTimer();
      for (const off of unsubscribe) off?.();
    },
  };
}
