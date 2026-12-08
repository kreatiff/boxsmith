import { cutName } from '../model/project';
import type { BoxParams } from '../model/schema';

export type VersionKind = 'auto' | 'named' | 'restore';
export type SnapshotReason = 'edit' | 'leave' | 'hidden' | 'restore' | 'fix';

export type BoxVersion = {
  id: string;
  projectKey: string;
  boxId: string;
  kind: VersionKind;
  label: string | null;
  params: BoxParams;
  createdAt: string;
};

export const AUTO_INTERVAL_MS = 10 * 60_000;
export const VERSION_LABEL_MAX = 80;
const DAY_MS = 86_400_000;
const AUTO_KEEP_RECENT = 30;
const AUTO_KEEP_DAILY_DAYS = 30;

export function normalizeLabel(raw: string): string {
  return cutName(raw, VERSION_LABEL_MAX);
}

export function sameParams(a: BoxParams, b: BoxParams): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Should we snapshot `params` now? Never mid-drag, never a duplicate of the latest version. */
export function shouldSnapshot(
  latest: BoxVersion | undefined,
  params: BoxParams,
  reason: SnapshotReason,
  now: number,
  interacting: boolean,
): boolean {
  if (interacting) return false;
  if (latest && sameParams(latest.params, params)) return false;
  if (reason === 'edit') {
    if (!latest) return true;
    const prevTs = Date.parse(latest.createdAt);
    if (Number.isNaN(prevTs)) return true;
    return now - prevTs >= AUTO_INTERVAL_MS;
  }
  return true;
}

/**
 * Ids to delete: keep every named version; keep the newest 30 auto/restore versions,
 * plus the newest one of each of the last 30 days, and never prune the latest version.
 */
export function toPrune(versions: BoxVersion[], now: number): string[] {
  if (versions.length <= 1) return [];
  const indexed = versions.map((v, i) => ({ v, i, ts: Date.parse(v.createdAt) }));
  indexed.sort((a, b) => {
    const aNaN = Number.isNaN(a.ts);
    const bNaN = Number.isNaN(b.ts);
    if (aNaN !== bNaN) return aNaN ? 1 : -1;
    if (!aNaN && b.ts !== a.ts) return b.ts - a.ts;
    return a.i - b.i;
  });

  const keep = new Set<string>();
  keep.add(indexed[0].v.id);

  let autoKept = 0;
  const dailyKept = new Set<string>();
  const dayCutoff = now - AUTO_KEEP_DAILY_DAYS * DAY_MS;

  for (const { v, ts } of indexed) {
    if (v.kind === 'named') {
      keep.add(v.id);
      continue;
    }
    if (autoKept < AUTO_KEEP_RECENT) {
      keep.add(v.id);
      autoKept++;
    }
    if (!Number.isNaN(ts) && ts >= dayCutoff && ts <= now + DAY_MS) {
      const dayKey = new Date(ts).toISOString().slice(0, 10);
      if (!dailyKept.has(dayKey)) {
        dailyKept.add(dayKey);
        keep.add(v.id);
      }
    }
  }

  return indexed.filter(({ v }) => !keep.has(v.id)).map(({ v }) => v.id);
}
