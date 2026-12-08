import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutosave, failureKind, retryDelay, type AutosaveStatus, type Timers } from '../../src/cloud/autosave';
import type { SaveResult } from '../../src/cloud/projects';

type Pending = { resolve: (r: SaveResult) => void };

/** A `save` whose calls stay open until the test settles them. */
function controllableSave() {
  const calls: Pending[] = [];
  const save = vi.fn(
    () =>
      new Promise<SaveResult>((resolve) => {
        calls.push({ resolve });
      }),
  );
  /** Settle the oldest open call, then let the engine react. */
  const settle = async (r: SaveResult) => {
    calls.shift()!.resolve(r);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { save, calls, settle };
}

const ok = (revision = 2): SaveResult => ({ ok: true, revision });
const offline: SaveResult = { ok: false, reason: 'offline', status: 0, code: 'NETWORK_ERROR', message: 'Failed to fetch' };
const failure = (status: number, code?: string): SaveResult => ({ ok: false, reason: 'error', status, code, message: 'Nope' });

let timers: Timers;
let statuses: AutosaveStatus[];
const last = () => statuses.at(-1);
const kinds = () => statuses.map((s) => s.kind);

/** Signals the browser would send. */
function signals() {
  const online = new Set<() => void>();
  const hidden = new Set<() => void>();
  return {
    onOnline: (fn: () => void) => (online.add(fn), () => void online.delete(fn)),
    onHidden: (fn: () => void) => (hidden.add(fn), () => void hidden.delete(fn)),
    goOnline: () => online.forEach((fn) => fn()),
    hide: () => hidden.forEach((fn) => fn()),
    count: () => online.size + hidden.size,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as number), now: () => Date.now() };
  statuses = [];
});
afterEach(() => vi.useRealTimers());

function engine(save: () => Promise<SaveResult>, extra: { dirty?: boolean } = {}) {
  const sig = signals();
  const autosave = createAutosave({ save, timers, onStatus: (s) => statuses.push(s), onOnline: sig.onOnline, onHidden: sig.onHidden, ...extra });
  return { autosave, ...sig };
}

describe('autosave timing', () => {
  it('saves 1.5 s after the last edit', async () => {
    const { save, settle } = controllableSave();
    const { autosave } = engine(save);
    expect(last()).toEqual({ kind: 'saved' });
    autosave.edit();
    expect(last()).toEqual({ kind: 'pending' });
    await vi.advanceTimersByTimeAsync(1000);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1499);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(last()).toEqual({ kind: 'saving' });
    await settle(ok());
    expect(last()).toEqual({ kind: 'saved' });
    expect(autosave.hasUnsaved()).toBe(false);
  });

  it('saves at most 10 s after the first unsaved edit, however often the user edits', async () => {
    const { save } = controllableSave();
    const { autosave } = engine(save);
    for (let t = 0; t < 9_900; t += 900) {
      autosave.edit();
      await vi.advanceTimersByTimeAsync(900);
    }
    expect(save).not.toHaveBeenCalled();
    autosave.edit(); // at 9.9 s: the debounce would say 11.4 s
    await vi.advanceTimersByTimeAsync(99);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs one save at a time and saves edits made during a save afterwards', async () => {
    const { save, calls, settle } = controllableSave();
    const { autosave } = engine(save);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
    // Edits while the save runs: no second save in parallel, even past the 10 s cap.
    autosave.edit();
    await vi.advanceTimersByTimeAsync(20_000);
    autosave.edit();
    expect(save).toHaveBeenCalledTimes(1);
    expect(autosave.hasUnsaved()).toBe(true);
    const before = statuses.length;
    await settle(ok(2));
    // The first save worked, but it did not have the later edits: never "Saved" here. They were first made long
    // ago, so they are due at once (10 s cap).
    expect(kinds().slice(before)).toEqual(['pending', 'saving']);
    expect(autosave.hasUnsaved()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(1);
    await settle(ok(3));
    expect(last()).toEqual({ kind: 'saved' });
    expect(autosave.hasUnsaved()).toBe(false);
  });

  it('debounces an edit made during a short save from the edit', async () => {
    const { save, settle } = controllableSave();
    const { autosave } = engine(save);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(200);
    autosave.edit();
    await settle(ok());
    await vi.advanceTimersByTimeAsync(1499);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('saves at once when the page is hidden', async () => {
    const { save, settle } = controllableSave();
    const { autosave, hide } = engine(save);
    hide(); // nothing to save
    expect(save).not.toHaveBeenCalled();
    autosave.edit();
    hide();
    expect(save).toHaveBeenCalledTimes(1);
    // The page may be closing: the request should outlive it.
    expect(save).toHaveBeenLastCalledWith({ keepalive: true });
    await settle(ok());
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenLastCalledWith({ keepalive: false });
  });

  it('saves a copy that starts with unsaved changes at once', async () => {
    const { save, settle } = controllableSave();
    engine(save, { dirty: true });
    expect(save).toHaveBeenCalledTimes(1);
    expect(kinds()).toEqual(['saving']);
    await settle(ok());
    expect(last()).toEqual({ kind: 'saved' });
  });

  it('flush saves now and waits for the save, including one for edits made meanwhile', async () => {
    const { save, settle } = controllableSave();
    const { autosave } = engine(save);
    autosave.edit();
    let done = false;
    const flushed = autosave.flush().then(() => (done = true));
    expect(save).toHaveBeenCalledTimes(1);
    autosave.edit();
    await settle(ok(2));
    expect(save).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    await settle(ok(3));
    await flushed;
    expect(autosave.hasUnsaved()).toBe(false);
  });

  it('flush stops after one failed attempt while offline instead of looping immediately', async () => {
    const { save, settle } = controllableSave();
    const { autosave } = engine(save);
    autosave.edit();
    const flushed = autosave.flush();
    expect(save).toHaveBeenCalledTimes(1);
    await settle({ ok: false, reason: 'offline' });
    await flushed;
    expect(save).toHaveBeenCalledTimes(1);
    expect(last()).toEqual({ kind: 'offline', retryInMs: 2000 });
  });

  it('stops everything on dispose', async () => {
    const { save } = controllableSave();
    const { autosave, count } = engine(save);
    expect(count()).toBe(2);
    autosave.edit();
    autosave.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).not.toHaveBeenCalled();
    expect(count()).toBe(0);
  });
});

describe('autosave failures', () => {
  it('retries offline saves after 2, 4, 8 … 60 s, and edits wait for the retry', async () => {
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(retryDelay)).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
    const { save, settle } = controllableSave();
    const { autosave } = engine(save);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    await settle(offline);
    expect(last()).toEqual({ kind: 'offline', retryInMs: 2000 });
    expect(autosave.hasUnsaved()).toBe(true);
    autosave.edit(); // does not bring the retry forward
    await vi.advanceTimersByTimeAsync(1999);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);
    await settle(offline);
    expect(last()).toEqual({ kind: 'offline', retryInMs: 4000 });
    await vi.advanceTimersByTimeAsync(4000);
    await settle(offline);
    expect(last()).toEqual({ kind: 'offline', retryInMs: 8000 });
    await vi.advanceTimersByTimeAsync(8000);
    expect(save).toHaveBeenCalledTimes(4);
    await settle(ok(5));
    expect(last()).toEqual({ kind: 'saved' });
    // The backoff starts again from 2 s.
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    await settle(offline);
    expect(last()).toEqual({ kind: 'offline', retryInMs: 2000 });
  });

  it('retries at once when the browser comes back online', async () => {
    const { save, settle } = controllableSave();
    const { autosave, goOnline } = engine(save);
    goOnline(); // nothing waiting
    expect(save).not.toHaveBeenCalled();
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    await settle(offline);
    await vi.advanceTimersByTimeAsync(1000);
    goOnline();
    expect(save).toHaveBeenCalledTimes(2);
    goOnline(); // already saving
    expect(save).toHaveBeenCalledTimes(2);
    await settle(ok());
    expect(last()).toEqual({ kind: 'saved' });
    // The cancelled retry does not fire later.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('retries other errors with the same backoff', async () => {
    const { save, settle } = controllableSave();
    const { autosave } = engine(save);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    await settle(failure(500, 'INTERNAL_ERROR'));
    expect(last()).toEqual({ kind: 'error', retryInMs: 2000, message: 'Nope' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
    // A save that throws counts as an error too.
    const throwing = vi.fn(async (): Promise<SaveResult> => {
      throw new Error('boom');
    });
    statuses = [];
    const second = engine(throwing);
    second.autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    expect(last()).toEqual({ kind: 'error', retryInMs: 2000, message: 'boom' });
  });

  it.each([
    [failure(401, 'UNAUTHORIZED'), { kind: 'signed-out' }],
    [failure(404, 'NOT_FOUND'), { kind: 'missing' }],
    [{ ok: false, reason: 'conflict', status: 409, code: 'CONFLICT', revision: 7 } as SaveResult, { kind: 'conflict', revision: 7 }],
  ])('stops saving on %o', async (result, status) => {
    const { save, settle } = controllableSave();
    const { autosave, goOnline, hide } = engine(save);
    autosave.edit();
    await vi.advanceTimersByTimeAsync(1500);
    await settle(result);
    expect(last()).toEqual(status);
    autosave.edit();
    goOnline();
    hide();
    await autosave.flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(last()).toEqual(status);
    expect(autosave.hasUnsaved()).toBe(true);
  });

  it.each([[failure(413, 'PAYLOAD_TOO_LARGE')], [failure(400, 'INVALID_PROJECT')]])(
    'stops retrying a project the server will not take (%o) until the next edit',
    async (result) => {
      const { save, settle } = controllableSave();
      const { autosave, goOnline, hide } = engine(save);
      autosave.edit();
      await vi.advanceTimersByTimeAsync(1500);
      await settle(result);
      expect(last()).toEqual({ kind: 'too-large' });
      goOnline();
      hide();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(save).toHaveBeenCalledTimes(1);
      // The edit may have made it small enough.
      autosave.edit();
      await vi.advanceTimersByTimeAsync(1500);
      expect(save).toHaveBeenCalledTimes(2);
      await settle(ok());
      expect(last()).toEqual({ kind: 'saved' });
    },
  );

  it('classifies save results', () => {
    expect(failureKind({ ok: false, reason: 'conflict', status: 409 })).toBe('conflict');
    expect(failureKind({ ok: false, reason: 'offline', status: 0 })).toBe('offline');
    expect(failureKind(failure(0, 'NETWORK_ERROR') as never)).toBe('error'); // aborted, not offline
    expect(failureKind(failure(401) as never)).toBe('signed-out');
    expect(failureKind(failure(404) as never)).toBe('missing');
    expect(failureKind(failure(413) as never)).toBe('too-large');
    expect(failureKind(failure(400, 'INVALID_PROJECT') as never)).toBe('too-large');
    expect(failureKind(failure(400, 'INVALID_REQUEST') as never)).toBe('error');
    expect(failureKind(failure(503, 'SERVER_ERROR') as never)).toBe('error');
  });
});
