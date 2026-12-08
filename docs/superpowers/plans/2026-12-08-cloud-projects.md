# Cloud projects, accounts and multi-box projects: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Scope note:** this plan covers three subsystems. Phase 1 is written step by step and can start now. Phases 2–5 are specified at task level: files, schema, SQL, rules and tests. Expand each into a step-by-step plan when you start it, because some depend on the open questions in §2.

**Goal:** Group several boxes into a *project*. Check that the boxes in a project fit together (stacked, or one inside another). Let people sign in and keep their projects in Cloudflare D1 as JSON text. The app keeps working with no account.

**Architecture:** A new `Project` document (Zod schema) holds the boxes and their relations. It is the single format for autosave, project files, share links, 3MF metadata and the database row. The existing `useBoxStore` stays the editor for the *active* box; a new `useProjectStore` owns the project and swaps boxes in and out of the editor. Cloud saving runs through same-origin `/api/*` routes on the existing Cloudflare Worker (`worker/index.ts`, alongside static Workers Assets), backed by Cloudflare D1 and Better Auth with `HttpOnly` session cookies and explicit `owner_id` ownership checks. Compatibility checks are pure functions over `derive()` output. They give instant results, and an on-demand Manifold interference test in the geometry worker backs them up.

**Tech stack:** Existing Vite 8 + React 19 + Zustand 5 + Zod 4 + fflate + manifold-3d + Cloudflare Workers Assets (`wrangler`), plus `better-auth` on Cloudflare Workers + Cloudflare D1 (SQLite), Resend (or Cloudflare Email Service) for auth emails, and Wrangler D1 migrations.

---

## 1. Decisions (recommended defaults)

| # | Decision | Recommendation | Why |
|---|---|---|---|
| D1 | Store JSON or share URLs? | **JSON text, in a D1 `text` column checked with `json_valid()`.** | A share URL is just `base64url(JSON)` (see `src/model/urlState.ts`), so storing it adds 33 % size and removes validation and querying. With SQLite JSON checks, D1 enforces valid object shape and `< 256 KB` size, lets us compute `box_count` as a generated column, and lets the app rebuild the URL whenever needed. |
| D2 | Table layout | **One row per project; the whole project (all boxes and relations) is one `doc text` JSON column.** | Saving and loading become a single row write or read, in the same format as files and links. A 10-box project is about 20 KB. Split boxes into their own table only if real-time co-editing arrives (D5). |
| D3 | Single designs | **Every saved design is a project.** A plain box is a one-box project. | One code path, one list of "my projects", one share mechanism. |
| D4 | Accounts | **Optional.** Signed out, the app works exactly as today (local autosave, files, links). Signing in adds cloud save, My projects and short share links. | Keeps the "no account needed" promise in the README for people who just want one box. |
| D5 | "Multi-user" meaning | **Confirmed: each person has an account and private projects; others can *view* a project through a share link and copy it.** No joint editing. | Owner-scoped Worker queries (`WHERE id = ? AND owner_id = ?`) are simple and safe. |
| D6 | Sign-in methods | **Confirmed: Google, email magic link, and email + password.** | Two of the three send email (confirmation, magic link, password reset), handled by Better Auth calling Resend (or Cloudflare Email Service) from the Worker (Phase 2). |
| D7 | Where the backend lives | **Same Cloudflare Worker (`boxsmith.1pod.top`) via `assets.run_worker_first: ["/api/*"]`.** | Same-origin `/api/*` with `HttpOnly` session cookies, zero CORS config, and one `npm run deploy` for both static assets and API. |
| D8 | What "fit together" means | **Confirmed: all three.** `stack` (A sits on B) and `inside` (A is an insert in B) in Phase 4. Drawer layout (boxes side by side in a container) in Phase 5, because it needs its own 2D editor. | Stacking already exists in the geometry (lip/recess). |
| D9 | Version history | **Per box: automatic snapshots while you edit, plus named versions you save yourself. Restore, or copy a version into a new box.** Stored in IndexedDB for local projects and in a `box_versions` table in D1 for cloud projects (Phase 3b). | Kept out of the project document, so autosave stays small. The table cascades with its project (`ON DELETE CASCADE`), so deleting a project removes its history. |

## 2. Answers (2026-12-08)

1. **Fit:** all three (stack, inside, drawer layout).
2. **Sign-in:** Google, email magic link, email + password.
3. **Sharing:** view only.
4. **Cloudflare Workers + D1 plan:** Free tier (switched from Supabase Free after hitting its 2-active-project limit). Benefits and limits:
   - **Never pauses after inactivity** (5M rows read/day, 100k rows written/day, 5 GB storage across up to 10 DBs).
   - **No automatic daily backups on Free tier** beyond D1 Time Travel (7 days on Free, 30 days on Paid). Mitigated by "Download all my projects" (Phase 3) and optional scheduled `wrangler d1 export`.
   - Leaked-password checking is not built in; Better Auth enforces minimum 10 chars with letters + digits + Cloudflare Turnstile bot protection.

## 3. Architecture

```
Browser: boxsmith.1pod.top (Workers Assets + Worker API)
 ├─ useBoxStore ............ editor for the ACTIVE box (unchanged panels, undo/redo)
 ├─ useProjectStore ........ Project doc: name, boxes[], relations[]; localStorage autosave
 │    └─ parks each box's undo history while another box is active
 ├─ model/compat.ts ........ rules over derive(): stack + inside → Issue[] with one-click fixes
 ├─ geometry worker ........ buildBox (per-box cache) + checkFit (Manifold interference)
 └─ /api/* (same-origin Worker) ... worker/index.ts + Better Auth + Cloudflare D1
        ├─ Better Auth (/api/auth/*: Google, magic link, email + password; Resend; Turnstile)
        └─ D1 SQLite: user/session/account/verification (Better Auth)
                      projects(doc text, revision, share_id)  ← owner-scoped API
                      box_versions(project_id, box_id, params) ← version history (Phase 3b)
                      GET /api/shared/:shareId                 ← the only anonymous read path
```

**One document, many uses.** `Project` (format 2) is what goes into localStorage, `.boxsmith.json` files, `#P=` links (deflate + base64url), `projects.doc`, and the zip of exports. Old single-box inputs (`#p=` links, old `.json` saves, 3MF `design.json` format 1) are wrapped into a one-box project by `parseProject`.

### File map

| File | Status | Responsibility |
|---|---|---|
| `src/model/project.ts` | create | `ProjectSchema`, `parseProject`, `projectFromParams`, `newBoxId` |
| `src/model/urlState.ts` | modify | add `encodeProject`, `decodeProject`, `projectFromHash`, `projectShareUrl` |
| `src/store/useBoxStore.ts` | modify | drop `persist` and the startup hash logic; add `History` type and `switchTo()` |
| `src/store/useProjectStore.ts` | create | project state, box add/duplicate/remove/rename/switch, legacy migration, persist |
| `src/store/bootstrap.ts` | create | startup: share link vs autosave vs cloud route |
| `src/ui/project/ProjectBar.tsx` | create | project name, box chips, add/duplicate/delete, save status |
| `src/ui/panel/Panel.tsx` | modify | render `<ProjectBar/>` above the sections |
| `src/ui/Toolbar.tsx` | modify | Save/Open/Share work on projects |
| `src/cloud/auth.ts` | create (P2) | zero-dep fetch client for `/api/auth/*`, `CLOUD_ENABLED` |
| `worker/index.ts`, `worker/auth.ts`, `worker/email.ts`, `worker/env.ts` | create (P2) | Worker entrypoint (`/api/auth/*`, `/api/health`, `/api/projects/*`), Better Auth + D1 + Resend |
| `src/store/useAuthStore.ts` | create (P2) | session, user, sign in/up/out, password reset |
| `src/ui/account/AccountMenu.tsx`, `SignInDialog.tsx`, `NewPasswordDialog.tsx`, `TurnstileWidget.tsx` | create (P2) | auth UI |
| `migrations/0001_init.sql` | create (P2) | Better Auth tables + `projects` table + 500-project trigger |
| `src/cloud/projects.ts` | create (P3) | list/load/create/save/delete/share via `/api/projects/*` |
| `src/cloud/autosave.ts` | create (P3) | debounced cloud save, revision conflicts, offline retry |
| `src/router.ts` | create (P3) | `/`, `/p/<id>`, `/s/<shareId>` |
| `src/ui/account/ProjectsDialog.tsx` | create (P3) | My projects list with client-drawn footprints |
| `src/history/rules.ts`, `describe.ts`, `store.ts`, `localStore.ts`, `cloudStore.ts`, `recorder.ts` | create (P3b) | box version snapshots, retention, change summaries, IndexedDB/D1 storage |
| `src/ui/history/HistoryPanel.tsx`, `VersionBanner.tsx` | create (P3b) | version list, preview, restore |
| `migrations/0003_box_versions.sql` | create (P3b) | `box_versions` table in D1 |
| `src/model/fit.ts` | create (P4) | rounded-rect signed distance, compartments, headroom |
| `src/model/compat.ts` | create (P4) | `checkProject()`, `applyFix()`, "add matching box" helpers |
| `src/ui/project/IssuesPanel.tsx` | create (P4) | issues list + Fix buttons; badges on box chips |
| `src/worker/geometry.worker.ts` | modify (P5) | `checkFit()`; build cache in `client.ts` |
| `src/ui/viewer/ProjectView.tsx` | create (P5) | all boxes assembled in 3D |
| `tests/model/project.test.ts`, `tests/store/project.test.ts`, `tests/model/compat.test.ts`, `tests/geometry/fit.test.ts` | create | tests per phase |

---

## Phase 1: Project model, local only (step by step)

This phase has no new dependencies and no account. Afterwards you can keep several boxes in one project, switch between them with each box keeping its own undo history, and save, open and share the whole project.

### Task 1.1: Project schema and parser

**Files:**
- Create: `src/model/project.ts`
- Test: `tests/model/project.test.ts`

- [x] **Step 1: Write the failing tests**

```ts
// tests/model/project.test.ts
import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import { parseProject, projectFromParams, PROJECT_FORMAT } from '../../src/model/project';

describe('parseProject', () => {
  it('round-trips a project', () => {
    const p = projectFromParams({ ...DEFAULT_PARAMS, width: 90 }, 'Desk');
    expect(parseProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it('wraps bare box params (old .json saves and #p= links) into a one-box project', () => {
    const p = parseProject({ ...DEFAULT_PARAMS, width: 77 })!;
    expect(p.format).toBe(PROJECT_FORMAT);
    expect(p.boxes).toHaveLength(1);
    expect(p.boxes[0].params.width).toBe(77);
  });

  it('wraps a format-1 3MF design.json', () => {
    const p = parseProject({ app: 'boxsmith', format: 1, params: { ...DEFAULT_PARAMS, depth: 55 } })!;
    expect(p.boxes[0].params.depth).toBe(55);
  });

  it('keeps the good boxes when one entry is not an object, and repairs bad fields', () => {
    const p = parseProject({
      name: '',
      boxes: [42, { id: 'a', name: 'Tray', quantity: -3, params: { width: 'wide' } }],
    })!;
    expect(p.name).toBe('Untitled project');
    expect(p.boxes).toHaveLength(1);
    expect(p.boxes[0]).toMatchObject({ id: 'a', name: 'Tray', quantity: 1 });
    expect(p.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
  });

  it('gives each box a unique id', () => {
    const p = parseProject({ boxes: [{ id: 'x', params: {} }, { id: 'x', params: {} }] })!;
    expect(new Set(p.boxes.map((b) => b.id)).size).toBe(2);
  });

  it('returns null for non-objects and for projects without usable boxes', () => {
    expect(parseProject(null)).toBeNull();
    expect(parseProject([1, 2])).toBeNull();
    expect(parseProject({ boxes: [] })).toBeNull();
  });
});
```

- [x] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/model/project.test.ts`
Expected: FAIL with `Failed to resolve import "../../src/model/project"`.

- [x] **Step 3: Implement**

```ts
// src/model/project.ts
import { z } from 'zod';
import { parseParams, type BoxParams } from './schema';

/** Format 1 = a single box (`{ app, format: 1, params }` in 3MF design.json). Format 2 = a project. */
export const PROJECT_FORMAT = 2;
export const MAX_BOXES = 50;

export const newBoxId = () => crypto.randomUUID().slice(0, 8);

export const ProjectBoxSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/).catch(() => newBoxId()),
  name: z.string().trim().min(1).max(80).catch('Box'),
  /** How many to print. */
  quantity: z.number().int().min(1).max(99).catch(1),
  /** Box design; bad fields fall back to defaults one by one (see parseParams). */
  params: z.unknown().transform((v) => parseParams(v)),
});

export const ProjectSchema = z.object({
  app: z.literal('boxsmith').catch('boxsmith'),
  format: z.literal(PROJECT_FORMAT).catch(PROJECT_FORMAT),
  name: z.string().trim().min(1).max(120).catch('Untitled project'),
  boxes: z.array(ProjectBoxSchema).min(1).max(MAX_BOXES),
});

export type Project = z.infer<typeof ProjectSchema>;
export type ProjectBox = Project['boxes'][number];

export function projectFromParams(params: BoxParams, name = 'Untitled project'): Project {
  return { app: 'boxsmith', format: PROJECT_FORMAT, name, boxes: [{ id: newBoxId(), name: 'Box 1', quantity: 1, params }] };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Parse untrusted input (autosave, file, link, database row). Accepts a project, a format-1 design.json or bare
 * box params. Entries in `boxes` that are not objects are dropped; bad fields are repaired. Null = nothing usable.
 */
export function parseProject(input: unknown): Project | null {
  if (!isObject(input)) return null;
  if (input.format === 1 && 'params' in input) return projectFromParams(parseParams(input.params));
  if (!('boxes' in input)) return projectFromParams(parseParams(input));
  const boxes = (Array.isArray(input.boxes) ? input.boxes : []).slice(0, MAX_BOXES).flatMap((b) => {
    const r = ProjectBoxSchema.safeParse(b);
    return r.success ? [r.data] : [];
  });
  if (!boxes.length) return null;
  const project = ProjectSchema.parse({ ...input, boxes });
  const seen = new Set<string>();
  for (const b of project.boxes) {
    while (seen.has(b.id)) b.id = newBoxId();
    seen.add(b.id);
  }
  return project;
}
```

- [x] **Step 4: Run the tests and check they pass**

Run: `npx vitest run tests/model/project.test.ts`
Expected: 6 passed. Then `npm run typecheck`: no errors.

- [x] **Step 5: Commit**

```bash
git add src/model/project.ts tests/model/project.test.ts
git commit -m "Add the project document: several boxes in one design"
```

### Task 1.2: Compressed project links

**Files:**
- Modify: `src/model/urlState.ts`
- Test: `tests/model/project.test.ts` (append)

- [x] **Step 1: Write the failing tests** (append to `tests/model/project.test.ts`)

```ts
import { encodeParams, encodeProject, decodeProject, projectFromHash } from '../../src/model/urlState';

describe('project links', () => {
  it('round-trips a three-box project through #P=', () => {
    const p = projectFromParams(DEFAULT_PARAMS, 'Shelf');
    p.boxes.push({ ...p.boxes[0], id: 'b2', name: 'Box 2' }, { ...p.boxes[0], id: 'b3', name: 'Box 3' });
    expect(projectFromHash(`#P=${encodeProject(p)}`)).toEqual(p);
  });

  it('fits three boxes in less space than one uncompressed single-box link', () => {
    const p = projectFromParams(DEFAULT_PARAMS);
    p.boxes.push({ ...p.boxes[0], id: 'b2' }, { ...p.boxes[0], id: 'b3' });
    expect(encodeProject(p).length).toBeLessThan(encodeParams(DEFAULT_PARAMS).length);
  });

  it('still opens old #p= links as a one-box project', () => {
    const p = projectFromHash(`#p=${encodeParams({ ...DEFAULT_PARAMS, width: 66 })}`)!;
    expect(p.boxes[0].params.width).toBe(66);
  });

  it('returns null for garbage', () => {
    expect(decodeProject('not-deflate')).toBeNull();
    expect(projectFromHash('#nothing')).toBeNull();
  });
});
```

- [x] **Step 2: Run them and check they fail** (`npx vitest run tests/model/project.test.ts`: `encodeProject` is not exported).

- [x] **Step 3: Implement.** Add the following to `src/model/urlState.ts` and keep the existing exports:

```ts
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import { parseProject, projectFromParams, type Project } from './project';

const bytesToB64Url = (bytes: Uint8Array) => {
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64UrlToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** Project → deflated base64url string for `#P=…`. */
export function encodeProject(p: Project): string {
  return bytesToB64Url(deflateSync(strToU8(JSON.stringify(p)), { level: 9 }));
}

export function decodeProject(s: string): Project | null {
  try {
    return parseProject(JSON.parse(strFromU8(inflateSync(b64UrlToBytes(s)))));
  } catch {
    return null;
  }
}

/** `#P=` (project) wins; an old `#p=` (single box) opens as a one-box project. */
export function projectFromHash(hash: string): Project | null {
  const m = /[#&]P=([A-Za-z0-9_-]+)/.exec(hash);
  if (m) return decodeProject(m[1]);
  const single = paramsFromHash(hash);
  return single ? projectFromParams(single) : null;
}

export function projectShareUrl(p: Project, base = location.href.split('#')[0]): string {
  return `${base}#P=${encodeProject(p)}`;
}
```

- [x] **Step 4: Run the tests** (`npx vitest run tests/model/project.test.ts`: 10 passed).
- [x] **Step 5: Commit:** `git commit -am "Share whole projects in a compressed #P= link"`

### Task 1.3: Let the box editor switch boxes

**Files:**
- Modify: `src/store/useBoxStore.ts`

- [x] **Step 1: Edit the store.** Export the history type. Add a `switchTo` action that replaces params and history *without* recording an undo step. Remove the `persist` wrapper and the "share link wins" block at the bottom, because the project store now does both. Keep the history and rebuild subscribers, and widen the hash-clearing regex to `/[#&][pP]=/`.

```ts
export type History = { past: BoxParams[]; future: BoxParams[] };

// in Store:
  history: History;
  /** Show another box: replaces params and undo history without adding an undo step. */
  switchTo: (params: BoxParams, history: History) => void;

// in the store body (create<Store>()((set, get) => ({ ... })), no persist):
  switchTo: (params, history) => {
    // Only arm the skip when params really change, or the next real edit would be left out of the history.
    if (params !== get().params) skipHistory = true;
    lastEdit = 0;
    set({ params, history });
  },
```

- [x] **Step 2: Run the whole suite** (`npm test`). Expected: all existing tests still pass. None import the persist behaviour.
- [x] **Step 3: No commit yet.** The app has no autosave until Task 1.4, so commit both together.

### Task 1.4: Project store

**Files:**
- Create: `src/store/useProjectStore.ts`
- Create: `src/store/bootstrap.ts`
- Modify: `src/main.tsx` (import `./store/bootstrap` before rendering)
- Test: `tests/store/project.test.ts`

- [x] **Step 1: Write the failing tests**

```ts
// tests/store/project.test.ts
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';

vi.mock('../../src/worker/client', () => ({ geometryWorker: () => ({ build: async () => { throw new Error('no worker in tests'); } }) }));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
});

let useProjectStore: typeof import('../../src/store/useProjectStore').useProjectStore;
let useBoxStore: typeof import('../../src/store/useBoxStore').useBoxStore;

beforeAll(async () => {
  // The old single-box autosave, written by zustand persist.
  mem.set('box-designer:v1', JSON.stringify({ state: { params: { ...DEFAULT_PARAMS, width: 99 } }, version: 0 }));
  ({ useProjectStore } = await import('../../src/store/useProjectStore'));
  ({ useBoxStore } = await import('../../src/store/useBoxStore'));
});

describe('project store', () => {
  beforeEach(() => useProjectStore.getState().openProject(useProjectStore.getState().project));

  it('turns the old single-box autosave into a one-box project', () => {
    const { project } = useProjectStore.getState();
    expect(project.boxes).toHaveLength(1);
    expect(project.boxes[0].params.width).toBe(99);
    expect(useBoxStore.getState().params.width).toBe(99);
  });

  it('writes editor changes into the active box', () => {
    useBoxStore.getState().set('depth', 44);
    const { project, activeId } = useProjectStore.getState();
    expect(project.boxes.find((b) => b.id === activeId)!.params.depth).toBe(44);
  });

  it('keeps each box’s own undo history when switching', async () => {
    const first = useProjectStore.getState().activeId;
    useBoxStore.getState().set('width', 70);
    await new Promise((r) => setTimeout(r, 650)); // past the 600 ms coalescing window
    useBoxStore.getState().set('width', 71);
    const firstPast = useBoxStore.getState().history.past.length;
    useProjectStore.getState().addBox('blank');
    expect(useBoxStore.getState().history.past).toHaveLength(0);
    useProjectStore.getState().setActive(first);
    expect(useBoxStore.getState().history.past).toHaveLength(firstPast);
    expect(useBoxStore.getState().params.width).toBe(71);
  });

  it('duplicates the active box and never removes the last box', () => {
    const before = useProjectStore.getState().activeId;
    useProjectStore.getState().addBox('duplicate');
    const { project, activeId } = useProjectStore.getState();
    expect(activeId).not.toBe(before);
    expect(project.boxes.find((b) => b.id === activeId)!.params).toEqual(project.boxes.find((b) => b.id === before)!.params);
    for (const b of [...project.boxes]) useProjectStore.getState().removeBox(b.id);
    expect(useProjectStore.getState().project.boxes).toHaveLength(1);
  });

  it('applies a printer change to every box', () => {
    useProjectStore.getState().addBox('blank');
    useBoxStore.getState().set('printer', { bedX: 180, bedY: 180, bedZ: 180 });
    for (const b of useProjectStore.getState().project.boxes) expect(b.params.printer.bedX).toBe(180);
  });

  it('persists the project under boxsmith:project:v1', () => {
    expect(JSON.parse(mem.get('boxsmith:project:v1')!).state.project.boxes.length).toBeGreaterThan(0);
  });
});
```

- [x] **Step 2: Run them and check they fail** (`npx vitest run tests/store/project.test.ts`: module not found).

- [x] **Step 3: Implement the store**

```ts
// src/store/useProjectStore.ts
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_PARAMS, parseParams } from '../model/schema';
import { BOX_NAME_MAX, MAX_BOXES, MAX_QUANTITY, PROJECT_NAME_MAX, newBoxId, parseProject, projectFromParams, type Project, type ProjectBox } from '../model/project';
import { useBoxStore, type History } from './useBoxStore';

const LEGACY_KEY = 'box-designer:v1';
const EMPTY: History = { past: [], future: [] };

type ProjectStore = {
  project: Project;
  activeId: string;
  setName: (name: string) => void;
  addBox: (mode: 'blank' | 'duplicate') => void;
  removeBox: (id: string) => void;
  renameBox: (id: string, name: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setActive: (id: string) => void;
  /** Replace the whole project (file, share link, cloud). */
  openProject: (p: Project) => void;
};

/** Undo history of boxes that are not in the editor. In memory only. */
const parked = new Map<string, History>();

function legacyProject(): Project {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    return projectFromParams(raw ? parseParams(JSON.parse(raw)?.state?.params) : DEFAULT_PARAMS);
  } catch {
    return projectFromParams(DEFAULT_PARAMS);
  }
}

const mapBoxes = (p: Project, fn: (b: ProjectBox[]) => ProjectBox[]): Project => ({ ...p, boxes: fn(p.boxes) });

export const useProjectStore = create<ProjectStore>()(
  persist(
    (set, get) => {
      const initial = legacyProject();
      return {
        project: initial,
        activeId: initial.boxes[0].id,
        setName: (name) => set({ project: { ...get().project, name: name.trim().slice(0, PROJECT_NAME_MAX) || 'Untitled project' } }),
        addBox: (mode) => {
          // parseProject keeps only MAX_BOXES on reload, so never let the project grow past it.
          if (get().project.boxes.length >= MAX_BOXES) return;
          const editing = useBoxStore.getState().params;
          const active = get().project.boxes.find((b) => b.id === get().activeId);
          const box: ProjectBox = {
            id: newBoxId(),
            name: mode === 'duplicate' && active ? `${active.name} copy`.slice(0, BOX_NAME_MAX) : `Box ${get().project.boxes.length + 1}`,
            quantity: 1,
            params: mode === 'duplicate' ? editing : { ...DEFAULT_PARAMS, printer: editing.printer },
          };
          set({ project: mapBoxes(get().project, (b) => [...b, box]) });
          get().setActive(box.id);
        },
        removeBox: (id) => {
          const boxes = get().project.boxes;
          const i = boxes.findIndex((b) => b.id === id);
          if (boxes.length <= 1 || i < 0) return;
          if (id === get().activeId) get().setActive(boxes[i === 0 ? 1 : i - 1].id);
          parked.delete(id);
          set({ project: mapBoxes(get().project, (b) => b.filter((x) => x.id !== id)) });
        },
        renameBox: (id, name) =>
          set({ project: mapBoxes(get().project, (b) => b.map((x) => (x.id === id ? { ...x, name: name.trim().slice(0, BOX_NAME_MAX) || x.name } : x))) }),
        setQuantity: (id, q) =>
          set({ project: mapBoxes(get().project, (b) => b.map((x) => (x.id === id ? { ...x, quantity: Math.min(MAX_QUANTITY, Math.max(1, Math.round(q))) } : x))) }),
        setActive: (id) => {
          const { activeId, project } = get();
          const box = project.boxes.find((b) => b.id === id);
          if (!box || id === activeId) return;
          parked.set(activeId, useBoxStore.getState().history);
          set({ activeId: id });
          useBoxStore.getState().switchTo(box.params, parked.get(id) ?? EMPTY);
          parked.delete(id);
        },
        openProject: (p) => {
          parked.clear();
          set({ project: p, activeId: p.boxes[0].id });
          useBoxStore.getState().switchTo(p.boxes[0].params, EMPTY);
        },
      };
    },
    {
      name: 'boxsmith:project:v1',
      partialize: (s) => ({ project: s.project, activeId: s.activeId }),
      merge: (persisted, current) => {
        const saved = persisted as { project?: unknown; activeId?: unknown } | undefined;
        const project = parseProject(saved?.project);
        if (!project) return current;
        const activeId = project.boxes.some((b) => b.id === saved?.activeId) ? (saved!.activeId as string) : project.boxes[0].id;
        return { ...current, project, activeId };
      },
    },
  ),
);

// Editor changes land in the active box; a printer change applies to the whole project.
useBoxStore.subscribe((s, prev) => {
  if (s.params === prev.params) return;
  const { activeId, project } = useProjectStore.getState();
  const printerChanged = s.params.printer !== prev.params.printer;
  useProjectStore.setState({
    project: mapBoxes(project, (b) =>
      b.map((x) => (x.id === activeId ? { ...x, params: s.params } : printerChanged ? { ...x, params: { ...x.params, printer: s.params.printer } } : x)),
    ),
  });
});

// Start the editor on the active box.
{
  const { project, activeId } = useProjectStore.getState();
  useBoxStore.getState().switchTo((project.boxes.find((b) => b.id === activeId) ?? project.boxes[0]).params, EMPTY);
}
```

```ts
// src/store/bootstrap.ts — decides what the app opens with. Imported once from main.tsx.
import { projectFromHash } from '../model/urlState';
import { useProjectStore } from './useProjectStore';

export const BACKUP_KEY = 'boxsmith:project:previous';

const shared = typeof location !== 'undefined' ? projectFromHash(location.hash) : null;
if (shared) {
  // A share link replaces the local project, as before. Keep the old one so it can be restored.
  localStorage.setItem(BACKUP_KEY, JSON.stringify(useProjectStore.getState().project));
  useProjectStore.getState().openProject(shared);
}
```

- [x] **Step 4: Run the tests** (`npm test`: all pass, including 6 new ones; `npm run typecheck` is clean).
- [x] **Step 5: Commit:** `git add -A src/store src/main.tsx tests/store && git commit -m "Keep several boxes in a project; each keeps its own undo history"`

### Task 1.5: Project bar

**Files:**
- Create: `src/ui/project/ProjectBar.tsx`
- Modify: `src/ui/panel/Panel.tsx` (render `<ProjectBar />` as the first child of the panel)
- Modify: `src/styles.css` (append the `.projectbar` rules below)

- [x] **Step 1: Build the component.** It has a project name input and one chip per box (name, and `×N` when the quantity is above 1). Clicking a chip activates that box; double-clicking it renames the box inline. The active chip has a menu (Duplicate, Quantity, Delete, which is disabled for the last box). A `+` button opens a menu with Blank box and Duplicate this box. Keyboard: the chips are a `role="tablist"`, arrow keys move between them, and Delete removes a box after `confirm()`.

```tsx
// src/ui/project/ProjectBar.tsx (core; menus are plain <details> popovers like OpenInSlicer)
import { useProjectStore } from '../../store/useProjectStore';

export function ProjectBar() {
  const project = useProjectStore((s) => s.project);
  const activeId = useProjectStore((s) => s.activeId);
  const { setName, setActive, addBox, removeBox, renameBox } = useProjectStore.getState();
  return (
    <div className="projectbar">
      <input className="project-name" aria-label="Project name" defaultValue={project.name} key={project.name}
        onBlur={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <div role="tablist" aria-label="Boxes in this project" className="box-chips">
        {project.boxes.map((b) => (
          <button key={b.id} role="tab" aria-selected={b.id === activeId} className="box-chip"
            onClick={() => setActive(b.id)}
            onDoubleClick={() => { const n = prompt('Box name', b.name); if (n) renameBox(b.id, n); }}>
            {b.name}{b.quantity > 1 && <span className="qty">×{b.quantity}</span>}
          </button>
        ))}
        <details className="add-box">
          <summary aria-label="Add a box">+</summary>
          <button onClick={() => addBox('blank')}>Blank box</button>
          <button onClick={() => addBox('duplicate')}>Duplicate this box</button>
        </details>
      </div>
      {project.boxes.length > 1 && (
        <button className="ghost small" onClick={() => confirm('Delete this box?') && removeBox(activeId)}>Delete box</button>
      )}
    </div>
  );
}
```

```css
/* src/styles.css */
.projectbar { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--line); }
.project-name { font-weight: 600; background: transparent; border: 1px solid transparent; }
.project-name:hover, .project-name:focus { border-color: var(--line); }
.box-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.box-chip[aria-selected='true'] { background: var(--accent); color: var(--on-accent); }
.box-chip .qty { margin-left: 4px; opacity: 0.7; }
```

(Use the variable names that already exist in `styles.css`. Check `--line`, `--accent` and `--on-accent` against the theme tokens before pasting.)

- [x] **Step 2: Check in the browser.** Run `preview_start` with `boxsmith-5173`. First save `localStorage['box-designer:v1']` and `['boxsmith:project:v1']` so you can restore them afterwards. Then: add a blank box, change its width, switch back (the first box is unchanged, and undo works for each box), duplicate, delete, rename, and reload (the project persists).
- [x] **Step 3: Commit:** `git commit -am "Project bar: name the project and switch, add, duplicate and delete boxes"`

### Task 1.6: Save, Open and Share work on projects

**Files:**
- Modify: `src/ui/Toolbar.tsx`
- Modify: `README.md` (Workflow row: projects)

- [x] **Step 1: Save** writes `JSON.stringify(project, null, 2)` to `<project name>.boxsmith.json`.
- [x] **Step 2: Open** a `.json` file: `parseProject(raw)` → `openProject`. This accepts project files and old single-box saves. A `.3mf`: `readThreeMfDesign` → `openProject(projectFromParams(read.params))`, with the same messages as today.
- [x] **Step 3: Share** uses `projectShareUrl(project)`. Exports (STL, 3MF, Open in slicer) still act on the **active box**, and their file names start with the box name when the project has more than one box.
- [x] **Step 4: Reset** resets only the active box. Add **New project** to the presets menu; it opens `projectFromParams(DEFAULT_PARAMS)` after a `confirm()` when the current project has more than one box.
- [x] **Step 5:** Run `npm test && npm run build`, check in the browser (save a 3-box project, Reset, Open it again; open an old single-box `.json`; copy the share link into a fresh tab), then commit `"Save, open and share whole projects"`.

---

## Phase 2: Cloudflare D1 + Better Auth foundation (task level)

### Task 2.1: Create the D1 database and configure Workers + Assets

- Create D1 database `boxsmith` in Oceania (`npx wrangler d1 create boxsmith --location oc --binding DB`).
- Update `wrangler.jsonc`:
  - Set `"main": "worker/index.ts"`, `"compatibility_flags": ["nodejs_compat"]`, and `"assets": { "directory": "./dist", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/api/*"] }`.
  - Bind `DB` (`database_name: "boxsmith"`, `migrations_dir: "migrations"`) and enable `observability` logs + traces.
- Configure secrets in Wrangler (`wrangler secret put`) for production and `.dev.vars` (gitignored) for local dev:
  - `BETTER_AUTH_SECRET`: 32+ random bytes.
  - `RESEND_API_KEY` + `EMAIL_FROM` (`Boxsmith <auth@1pod.top>`, verified SPF/DKIM in Cloudflare DNS) for confirmation, magic link, and password reset emails (logs locally in dev when unset).
  - `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`: Google Cloud OAuth client (consent screen "Boxsmith", scopes `email` and `profile` only); callback `https://boxsmith.1pod.top/api/auth/callback/google` (and `http://localhost:5173/api/auth/callback/google` for dev).
  - **CAPTCHA:** Cloudflare Turnstile (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`), verified via Better Auth's `captcha` plugin on email auth routes (`x-captcha-response` header).

### Task 2.2: D1 schema migration (`migrations/0001_init.sql`)

Combines Better Auth's core SQLite tables (`user`, `session`, `account`, `verification` + indexes) with `projects`:

```sql
CREATE TABLE IF NOT EXISTS "projects" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "name" text NOT NULL DEFAULT 'Untitled project' CHECK (length("name") BETWEEN 1 AND 120),
  "doc" text NOT NULL CHECK (
    json_valid("doc")
    AND json_type("doc") = 'object'
    AND json_type("doc", '$.boxes') = 'array'
    AND length(CAST("doc" AS BLOB)) < 262144
  ),
  "box_count" integer GENERATED ALWAYS AS (
    CASE WHEN json_type("doc", '$.boxes') = 'array'
    THEN json_array_length("doc", '$.boxes') ELSE 0 END
  ) STORED,
  "revision" integer NOT NULL DEFAULT 1,
  "share_id" text UNIQUE,
  "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  "updated_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS "projects_owner_updated_idx" ON "projects" ("owner_id", "updated_at" DESC);

CREATE TRIGGER IF NOT EXISTS "projects_limit"
BEFORE INSERT ON "projects"
FOR EACH ROW
WHEN (SELECT count(*) FROM "projects" WHERE "owner_id" = NEW."owner_id") >= 500
BEGIN
  SELECT RAISE(ABORT, 'You have reached the limit of 500 projects');
END;
```

Apply locally and remotely with `npx wrangler d1 migrations apply boxsmith --local` / `--remote`, and run `npx wrangler types` to generate `worker-configuration.d.ts`.

### Task 2.3: Worker API, client, and auth UI

- `npm install better-auth`. Add `VITE_CLOUD_ENABLED=true` (and optional `VITE_TURNSTILE_SITE_KEY`) to `.env.production` (safe to commit; without it, forks/local builds hide the account UI). Type them in `src/vite-env.d.ts`.
- `worker/auth.ts` + `worker/index.ts` + `worker/email.ts`:
  - `betterAuth({ database: env.DB, basePath: '/api/auth', emailAndPassword: { enabled: true, minPasswordLength: 10, requireEmailVerification: true }, socialProviders: { google }, user: { deleteUser: { enabled: true } }, plugins: [magicLink, captcha] })`.
  - Enforce letter + digit password strength (`validatePasswordStrength`) on sign-up, password reset, and password change.
  - `GET /api/health` (DB ping), `GET /api/auth/capabilities` (Google/Turnstile availability), `/api/auth/*` (Better Auth handler), non-`/api/*` → `env.ASSETS.fetch(request)`.
- `src/cloud/auth.ts`: zero-dependency `fetch` wrapper for `/api/auth/*` (`credentials: 'same-origin'`, `x-captcha-response` header) and `shouldInitAtStartup()` (`?token=` / `?reset=1` or `boxsmith:auth:hint` in `localStorage` so signed-out visitors make zero auth network calls on page load).
- `src/store/useAuthStore.ts`: `{ user: AuthUser | null; status: 'unknown' | 'signed-out' | 'signed-in' | 'recovering'; resetToken: string | null; googleEnabled: boolean }`. It exposes:
  - `signInWithGoogle()`, `sendMagicLink(email, captchaToken)`, `signUp(email, password, captchaToken)`, `signInWithPassword(email, password, captchaToken)`, `resendConfirmation(email, captchaToken)`, `sendPasswordReset(email, captchaToken)`, `resetPasswordWithToken(newPassword)`, `changePassword(currentPassword, newPassword)`, `signOut()`.
  - Detects `?token=` / `?reset=1` redirects and strips auth params with `history.replaceState` while preserving `#P=`/`#p=` hashes.
- `src/ui/account/AccountMenu.tsx` (in the toolbar): shows **Sign in** when signed out, or an initial or avatar with a menu (My projects, Change password, Sign out, Delete account) when signed in.
- `src/ui/account/SignInDialog.tsx` has three views:
  - **Sign in:** Continue with Google, then email + password, with "Email me a sign-in link instead" and "Forgot password?"
  - **Create account:** email, password with a strength hint, confirm password; then "Check your email to confirm your account".
  - **Reset:** email → "Check your email".
  - Maps Better Auth error codes to plain messages (`INVALID_EMAIL_OR_PASSWORD`, `EMAIL_NOT_VERIFIED` with Resend button, `WEAK_PASSWORD`, `TOO_MANY_REQUESTS`, `USER_ALREADY_EXISTS` / `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`).
- `src/ui/account/NewPasswordDialog.tsx` opens when status is `recovering` (token reset) and is also used by Change password.
- Tests: unit-test `worker/index.ts` (`tests/worker/auth.test.ts`) and `useAuthStore` (`tests/store/auth.test.ts`), then verify live against `wrangler dev` + `vite dev` on `localhost:5173`.

---

## Phase 3: Cloud save and My projects (task level)

### Task 3.0: Auth hardening (found while reviewing Phase 2)

- **Rate limiting is off in production.** Better Auth enables its limiter only when `NODE_ENV === 'production'` (`create-context.mjs`: `enabled: options.rateLimit?.enabled ?? isProduction`). A Worker has no `NODE_ENV`, and the default `memory` storage is per isolate anyway. Configure:
  - `rateLimit: { enabled: true, storage: 'database', window: 60, max: 100, customRules: { '/sign-in/email': { window: 60, max: 5 }, '/sign-up/email': { window: 60, max: 3 }, '/sign-in/magic-link': { window: 60, max: 3 }, '/request-password-reset': { window: 60, max: 3 }, '/send-verification-email': { window: 60, max: 3 } } }`.
  - `advanced.ipAddress.ipAddressHeaders: ['cf-connecting-ip']`. Cloudflare sets this header and clients cannot spoof it.
  - Add the migration `migrations/0002_rate_limit.sql` with Better Auth's `rateLimit` table. Take the exact columns from Better Auth's own schema (`getAuthTables` in `node_modules/better-auth`), don't guess them.
  - Box versions move to `0003_box_versions.sql`.
- **Trusted origins:** production trusts only `https://boxsmith.1pod.top`, plus the request's own origin when that is the base URL. Trust the localhost origins only when the base URL's host is `localhost` or `127.0.0.1` (that is, under `wrangler dev`).
- **Tests:** a limited route returns 429 after its quota (`TOO_MANY_REQUESTS`, which the client already maps); a production base URL rejects an `Origin: http://localhost:5173` POST; the dev flow (vite proxy → `wrangler dev`) still works.

### Task 3.1: Worker routes and repository (`worker/projects.ts` + `src/cloud/projects.ts`)

Additions decided while catching up (2026-12-09):
- **Validate docs on the server.** The Worker runs the shared `parseProject` (from `src/model/project.ts`) on every write. It rejects null (400) and stores the *parsed* doc, so stored docs are always valid and never newer than the code. The `name` column comes from the parsed doc's name; the client never sends it separately.
- The server generates `id` and `share_id` with `crypto.randomUUID()`.
- Reject bodies over 300 KB with 413 before parsing.
- State-changing methods (`POST`, `PUT`, `DELETE`) require an `Origin` header that is a trusted origin; anything else gets 403. This is defence in depth on top of the `SameSite=Lax` cookie.
- **Tests use real SQL.** `tests/worker/d1.ts` is a small D1 shim over `node:sqlite` (Node 24 ships SQLite 3.51). It applies `migrations/*.sql` in order with `PRAGMA foreign_keys = ON`, which D1 also enforces. Then test owner isolation, conflicts, the 500 cap, cascades on user delete, and the anonymous shared read against it.

Worker routes (all authenticated via Better Auth session except `GET /api/shared/:shareId`; every query filters by `owner_id = user.id`):
- `GET /api/projects` → `SELECT id, name, box_count AS boxCount, updated_at AS updatedAt, share_id AS shareId FROM projects WHERE owner_id = ? ORDER BY updated_at DESC` (camelCase in JSON, like every other response)
- `GET /api/projects/:id` → single project owned by `user.id`
- `POST /api/projects` → `INSERT INTO projects (id, owner_id, name, doc) VALUES (?, ?, ?, ?)` (catches `projects_limit` 500 cap)
- `PUT /api/projects/:id` → `UPDATE projects SET name = ?, doc = ?, revision = revision + 1, updated_at = ... WHERE id = ? AND owner_id = ? AND revision = ? RETURNING revision` (0 rows → `409 Conflict`)
- `DELETE /api/projects/:id` → `DELETE FROM projects WHERE id = ? AND owner_id = ?`
- `POST /api/projects/:id/share` → toggles `share_id` (`crypto.randomUUID()` or `null`) for `owner_id = user.id`
- `GET /api/shared/:shareId` → public read returning `{ name, doc, updatedAt }` where `share_id = ?`

Client repository (`src/cloud/projects.ts`):
```ts
export type CloudSummary = { id: string; name: string; boxCount: number; updatedAt: string; shareId: string | null };
export type SaveResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'conflict' | 'offline' | 'error'; message?: string; code?: string; status?: number; revision?: number }; // revision: the server's, on 409

listProjects(): Promise<CloudSummary[]>
loadProject(id): Promise<{ project: Project; revision: number; shareId: string | null } | null>   // doc → parseProject
createProject(p: Project): Promise<{ id: string; revision: number }>
saveProject(id, p, revision): Promise<SaveResult>                                                // 409 → 'conflict'; fetch TypeError → 'offline'
deleteProject(id): Promise<void>
setSharing(id, on: boolean): Promise<string | null>
loadShared(shareId): Promise<{ project: Project; updatedAt: string } | null>
```

Test with a mocked `fetch` and in Worker tests: the conflict path, owner isolation, the offline path, and that `parseProject` runs on every doc that comes back.

### Task 3.2: Linking, routes and autosave

- The project store gets `cloud: { id: string; revision: number; savedAt: string } | null` and `dirty: boolean`. Persist them, and key the local copy per project: `boxsmith:project:v1` for local work, `boxsmith:project:<uuid>` for cloud projects. That way two tabs on different projects don't overwrite each other.
- `src/router.ts`: `/` = local project; `/p/<uuid>` = the owner's cloud project; `/s/<uuid>` = shared view. It uses `history.pushState` and `popstate`. The Workers Assets `single-page-application` fallback already serves `index.html` for these paths.
- `src/cloud/autosave.ts`, active while signed in and `cloud` is set:
  - Saves **1.5 s after the last edit, and at most 10 s after the first unsaved one**. Only one save runs at a time, and it also saves on `visibilitychange → hidden`.
  - Status shown in the project bar: **Saved · Saving… · Offline, changes kept on this device · Conflict**.
  - Offline: retry after 2, 4, 8 … 60 s and on the `online` event. The local copy is always written first, so nothing is lost.
  - **Conflict** dialog: *Load the other version* / *Keep mine* (re-read the revision, then save over it) / *Save mine as a copy* (`createProject`).
  - On load of `/p/<id>`: if the local copy is clean, take the cloud version when its revision is newer. If both changed, show the conflict dialog.
  - `beforeunload` warns only while changes are neither saved to the cloud nor written locally. The local write is synchronous, so in practice it never warns.
- First sign-in with a local project that differs from the default: show the prompt "Save ‘<name>’ to your account?", with **Save** (`createProject`, navigate to `/p/<id>`) or **Not now**.

Decided while starting the task (2026-12-09):
- **Switching the autosave key.** The store computes its persist key when it is created, from `location.pathname`: `/p/<uuid>` uses `boxsmith:project:<uuid>`, and anything else uses `boxsmith:project:v1`. On navigation it calls `useProjectStore.persist.setOptions({ name })` and then `persist.rehydrate()`. The new project must never be written under the old key. The legacy `box-designer:v1` migration applies only to the local key. The newer-format guard applies to every key.
- **Save to account.** The project bar has a **Save to account** button while you are signed in and on a local project. It does the same as the first sign-in prompt: `createProject`, then navigate to `/p/<id>`. The local slot then starts a fresh default project, because the work now lives in the account.
- **Signed out at `/p/<id>`:** go to `/` and open the sign-in dialog with "Sign in to open this project". After signing in, go back to `/p/<id>`. Pass that path as the `callbackURL` for Google and magic links.
- **Save failures, by `SaveResult.code` / `status`:**

  | Result | Status shown | Then |
  |---|---|---|
  | 401 | "Signed out · changes kept on this device" | Offer to sign in |
  | 404 | "No longer in your account" | Offer **Save mine as a copy** |
  | 413 or `INVALID_PROJECT` | "Too large to save to your account" | Stop retrying |
  | Other errors | "Couldn't save · retrying" | Same backoff as offline |

- **Keep mine** uses the `revision` that comes back with the 409, then saves again.
- **Sign out:** if a cloud project has unsaved changes, ask first. Then remove every `boxsmith:project:<uuid>` key and go to `/`, so a shared computer keeps no copies of the account's projects.
- **A `#P=` link opened at `/p/<id>`** opens into the local project at `/`.
- `/s/<id>` is only recognised by the router here; Task 3.4 builds the view.
- **Testability:** the autosave engine is a module with its dependencies injected (clock and timers, `save`, a status callback). Test it with fake timers: the debounce, the 10 s cap, a single save in flight, an edit made during a save, the backoff, `online`, `hidden`, and each failure kind.

### Task 3.3: My projects

`src/ui/account/ProjectsDialog.tsx`: a list sorted by last change. Each row shows a **client-drawn footprint** (an SVG made from `derive(firstBox.params)`: rounded rect plus divider lines; no images stored, as requested), the name, the box count and a relative time. Row actions: Open, Rename, Duplicate (load, then `createProject`), Share link (copy / stop sharing), Delete (confirm; hard delete). The dialog also has **New project** and **Import a .boxsmith.json**.

### Task 3.4: Shared view `/s/<shareId>`

Read-only: the editor panels are disabled and a banner says "Shared by its owner · **Make a copy**". Signed in, the copy goes to My projects; signed out, it becomes the local project, with the previous one backed up. If the owner stops sharing, the link shows "This project is no longer shared". Keep the `#P=` links for signed-out sharing.

### Task 3.5: Account and privacy

- **Delete account:** calls Better Auth's `deleteUser` endpoint (`POST /api/auth/delete-user`); projects and box versions cascade via `ON DELETE CASCADE` on `owner_id` / `project_id`.
- **Download all my projects:** a zip (fflate) of `.boxsmith.json` files.
- **README:** change "no account, no server, no upload" to say that accounts are optional, and what is stored: email or OAuth identity, project JSON, nothing else.
- **Sign-up dead end while email is off** (from the Task 3.0–3.1 review). With no Resend key, `REQUIRE_EMAIL_VERIFICATION` defaults to on. Sign-up then answers "check your email", but no email is sent and sign-in fails with `EMAIL_NOT_VERIFIED`. Fix: when email is off and verification is required, answer `POST /api/auth/sign-up/email` up front with `503 EMAIL_NOT_CONFIGURED`. Expose this in `/api/auth/capabilities`, so the dialog hides **Create account** or points to Google.

---

## Phase 3b: Box version history (task level)

The local half only needs Phase 1: IndexedDB storage, the snapshot rules and the UI. It can be built before Phases 2–3 if you want history sooner. The cloud half needs Phase 3.

**What the user sees.** A **History** button in the project bar opens a side panel for the active box:
- Versions are listed newest first, grouped by day. Each shows its time, its name (or "Auto-saved"), and a one-line summary of what changed since the version before it, e.g. "Width 120 → 100 mm · Lid none → hinged" (up to 3 changes, then "and N more").
- Clicking a version previews it in the viewport, read-only, with the banner "Viewing the version from 14:32 · **Restore** · **Copy as new box** · **Back to current**".
- **Save version…** asks for a name.
- Named versions can be renamed or deleted; automatic ones can be deleted.

### Task 3b.1: Snapshot and retention rules (pure, `src/history/rules.ts`)

```ts
export type VersionKind = 'auto' | 'named' | 'restore';
export type BoxVersion = { id: string; projectKey: string; boxId: string; kind: VersionKind; label: string | null; params: BoxParams; createdAt: string };

export const AUTO_INTERVAL_MS = 10 * 60_000;
/** Should we snapshot `params` now? Never mid-drag, never a duplicate of the latest version. */
export function shouldSnapshot(latest: BoxVersion | undefined, params: BoxParams, reason: 'edit' | 'leave' | 'hidden' | 'restore' | 'fix', now: number, interacting: boolean): boolean;
// 'edit': only when ≥ AUTO_INTERVAL_MS since latest.createdAt (or no latest). 'leave' (switching boxes), 'hidden'
// (tab hidden), 'restore' and 'fix': whenever params differ from latest. Equality = JSON.stringify of both.

/** Ids to delete: keep every named version; keep the newest 30 auto/restore versions, plus the newest one of each of the last 30 days. */
export function toPrune(versions: BoxVersion[], now: number): string[];
```

`src/history/describe.ts`: `describeChanges(before: BoxParams, after: BoxParams): string[]`. It compares a fixed, labelled list of fields: width, depth, wall, floor, corner radius, wall heights (a summary such as "Front 50 → 30 mm"), rim style, lid mode, latch, magnets, divider counts and printer. Units are mm, and values are rounded to 0.1.

Tests (`tests/history/rules.test.ts`, `tests/history/describe.test.ts`):
- No snapshot while `interacting`, and none for identical params.
- `'edit'` respects the 10-minute interval (fake timers).
- `'leave'`, `'hidden'`, `'restore'` and `'fix'` ignore the interval.
- `toPrune` keeps all named versions, cuts autos beyond 30 except the newest per day for 30 days, and never prunes the latest version.
- `describeChanges` produces exact strings for width, lid and wall-height changes, and nothing for identical params.

### Task 3b.2: Storage

`src/history/store.ts`:

```ts
export interface VersionStore {
  list(projectKey: string, boxId: string): Promise<BoxVersion[]>;          // newest first
  add(v: Omit<BoxVersion, 'id' | 'createdAt'>): Promise<BoxVersion>;
  rename(id: string, label: string): Promise<void>;
  remove(ids: string[]): Promise<void>;
  removeBox(projectKey: string, boxId: string): Promise<void>;
}
export function versionStore(): VersionStore;   // cloud store when the project is in the account, otherwise local
```

- **Local** (`src/history/localStore.ts`): plain `indexedDB` with no dependency. Database `boxsmith`, object store `versions` (keyPath `id`), index `byBox` on `[projectKey, boxId]`.
  - `projectKey` is `local:<localId>`. `localId` is a random id that the project store keeps beside the project, outside the doc, and that is renewed by `openProject`. Versions of a replaced project therefore don't mix with the new one.
  - The `boxsmith:project:previous` backup stores its `localId`, so restoring the previous project brings its history back.
  - At startup, local versions whose key is neither the current nor the backup project, and that are older than 30 days, are deleted.
  - Tests use the `fake-indexeddb` devDependency.
- **Cloud** (`src/history/cloudStore.ts` + Worker `/api/projects/:id/boxes/:boxId/versions`): the `box_versions` table below; `projectKey` is the project uuid.
- **Moving to the account:** "Save to account" (Phase 3, Task 3.2) also uploads the local project's versions (bulk insert, 100 per request), then deletes them locally.
- **Removing** a box calls `removeBox`. "Copy as new box" creates a new box with a fresh id and an empty history.

Migration `migrations/0003_box_versions.sql` (D1 SQLite):

```sql
CREATE TABLE IF NOT EXISTS "box_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects" ("id") ON DELETE CASCADE,
  "box_id" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('auto', 'named', 'restore')),
  "label" text CHECK (length("label") <= 80),
  "params" text NOT NULL CHECK (json_valid("params") AND json_type("params") = 'object' AND length(CAST("params" AS BLOB)) < 32768),
  "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS "box_versions_box_idx" ON "box_versions" ("project_id", "box_id", "created_at" DESC);
```

Worker routes enforce ownership by joining/checking `projects.owner_id = user.id`, reject non-label updates, and enforce caps (100 named versions, keep newest 200 automatic versions per box). Shared viewers (`/api/shared/:shareId`) never see history.

### Task 3b.3: Wiring and UI

- `src/history/recorder.ts` subscribes to `useBoxStore` (edits, `interacting`) and `useProjectStore` (box switches, `openProject`), and to `visibilitychange`.
  - It calls `shouldSnapshot`, then `store.add`, then prunes with `toPrune`.
  - Writes are fire-and-forget, with failures logged; editing never waits on history.
  - Cloud writes that fail while offline are queued in memory and retried with the autosave.
- **Restore** first snapshots the current params (`'restore'`, labelled "Before restoring the 14:32 version"), then `useBoxStore.load(version.params)`. The restore is a single undo step.
- **Preview:** `useViewStore.preview: { params: BoxParams; result: BuildResult | null } | null`. The history panel builds the version with `geometryWorker().build(params, 'full')`. The viewport draws `preview.result` instead of the live result, and the editing panels are disabled while previewing.
- Files:
  - `src/ui/history/HistoryPanel.tsx`
  - `src/ui/history/VersionBanner.tsx`
  - a History button in `ProjectBar.tsx`
- Browser check:
  - Edit a box, wait for (or force) a snapshot, change it more, preview the old version, restore it, undo the restore.
  - Rename and delete a named version.
  - Switch boxes: each shows only its own history.
  - Reload: history persists in IndexedDB.

---

## Phase 4: Box compatibility checks (task level)

### Task 4.1: Relations in the project document

Extend `ProjectSchema` and **bump `PROJECT_FORMAT` to 3**. `parseProject` returns null for formats newer than it knows, so an older client refuses a document with relations instead of stripping them and autosaving the stripped copy. Every later phase that adds fields to the document bumps the format the same way. The `.catch` defaults keep older documents valid:

```ts
export const RelationSchema = z.discriminatedUnion('kind', [
  /** `upper` sits on `lower` (same footprint). */
  z.object({ kind: z.literal('stack'), upper: z.string(), lower: z.string() }),
  /** `inner` is an insert inside `outer`, centred in the cavity or in a compartment; `rotated` turns it 90°. */
  z.object({ kind: z.literal('inside'), inner: z.string(), outer: z.string(), rotated: z.boolean().catch(false), clearance: z.number().min(0).max(5).catch(0.5) }),
]);
// ProjectSchema: relations: z.array(z.unknown()).catch([]) → parse each with RelationSchema, drop bad ones and ones that name missing boxes.
```

UI: the box chip menu gets **Sits on ▸ (boxes)**, **Goes inside ▸ (boxes)** and **Not linked**. The `+` menu gets **Stacking box (sits on this one)** and **Insert (goes inside this one)**. These create a pre-sized box plus the relation (see `boxToStackOn` and `insertFor` in Task 4.3). Deleting a box removes its relations.

### Task 4.2: Geometry helpers (`src/model/fit.ts`)

```ts
export type RoundRect = { hx: number; hy: number; r: number };   // half-sizes and corner radius, centred at the origin

/** Signed distance from (px, py) to a rounded rectangle; negative inside. */
export function sdRoundRect(px: number, py: number, { hx, hy, r }: RoundRect): number {
  const qx = Math.abs(px) - (hx - r), qy = Math.abs(py) - (hy - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Largest signed distance from `outer` over the outline of `inner` placed at (cx, cy). The SDF is convex,
 * so its maximum over a convex shape lies on the corner arcs (the straight edges peak at their ends, which
 * are arc ends). Fits with clearance c iff result ≤ −c.
 */
export function reach(inner: RoundRect, outer: RoundRect, cx = 0, cy = 0, steps = 32): number {
  let worst = -Infinity;
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    const ax = cx + sx * (inner.hx - inner.r), ay = cy + sy * (inner.hy - inner.r);
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * (Math.PI / 2);
      worst = Math.max(worst, sdRoundRect(ax + sx * inner.r * Math.cos(t), ay + sy * inner.r * Math.sin(t), outer));
    }
  }
  return worst;
}

/** Cavity of a box: inner half-sizes, corner radius rOuter − wall (≥ 0). */
export const cavity = (d: Derived): RoundRect => ({ hx: d.innerW / 2, hy: d.innerD / 2, r: Math.max(0, d.rOuter - d.wall) });
export const footprint = (d: Derived, rotated = false): RoundRect =>
  rotated ? { hx: d.outerD / 2, hy: d.outerW / 2, r: d.rOuter } : { hx: d.outerW / 2, hy: d.outerD / 2, r: d.rOuter };

/**
 * Compartments that an insert can use: flood-fill the divider grid across left-out pieces
 * (cells (a,b)–(a+1,b) join when !on.x[a][b]; (a,b)–(a,b+1) when !on.y[b][a]). Keep components that are
 * full rectangles of cells, as rects in box coordinates (edges at ±inner/2 and divider centre ± t/2).
 */
export function compartments(d: Derived): { cx: number; cy: number; rect: RoundRect }[];

/** Height an insert may have, from the top of the floor: the lowest wall point, less what a lid hangs into the box. */
export function headroom(d: Derived): number {
  const base = d.minHeight - d.floor;
  if (d.lid.mode === 'none') return base;
  return base - Math.max(d.lid.ribH, d.lid.magnet?.wedgeH ?? 0);   // conservative; Phase 5 mesh check is exact
}
```

Tests (`tests/model/fit.test.ts`):
- `sdRoundRect` matches hand-computed values on edges and corners.
- A 100×60 r6 insert in the cavity of a 120×80 (1.6 wall, r8) box fits with 0.5 clearance.
- An insert of the exact cavity size, with radius `max(0, Rc − c)` and half-sizes `H − c`, reaches exactly −c (±1e-3).
- The same insert with r = 0 fails only at the corners.
- `compartments` returns 2 rects for a 1×0 grid; it returns 1 merged rect when the piece is removed; an L-shaped merge is excluded.

### Task 4.3: Rules (`src/model/compat.ts`)

```ts
export type Issue = {
  id: string;                        // stable, e.g. 'stack-footprint:<upper>:<lower>'
  severity: 'error' | 'warning' | 'info';
  boxes: string[];
  message: string;                   // plain language, names the boxes and the numbers
  fix?: { label: string; boxId: string; patch: Partial<BoxParams> };
};
export function checkProject(p: Project): Issue[];               // derive() each box once (WeakMap cache by params object)
export function applyFix(p: Project, fix: NonNullable<Issue['fix']>): Project;   // parseParams({ ...box.params, ...patch })
export function boxToStackOn(lower: BoxParams): BoxParams;      // outer W/D, radius, wall, rim copied; flat walls
export function insertFor(outer: BoxParams, clearance: number): BoxParams;   // footprint = cavity offset by −c; height = headroom − 1
```

Rules. `U` = upper, `L` = lower, `I` = inner, `O` = outer; `du`, `dl`, … = `derive(params)`. Compare **derived** values, not raw params, because derive clamps sizes and lips. ε = 0.05 mm.

| Id | When | Severity | Check | Fix |
|---|---|---|---|---|
| `stack-structure` | — | error | No stack cycles; at most one box directly on each box. | — |
| `stack-footprint` | stack | error | `|du.outerW − dl.outerW| ≤ ε` and the same for D. | U: `dimensionMode:'outer', width, depth` from L |
| `stack-radius` | stack | error | `|du.rOuter − dl.rOuter| ≤ ε` | U: `cornerRadius = dl.rOuter` |
| `stack-level` | stack | error | `dl.maxHeight − dl.minHeight < 0.01` (L's top must be level, or U tilts). | L: all walls flat at `dl.maxHeight` |
| `stack-no-recess` | L lip, U not | error | U would rest on L's tongue and slide around. | U: `rim = L.rim` |
| `stack-loose` | U lip, L not | warning | U sits flat but isn't held in place. | L: `rim = U.rim` |
| `stack-plain` | neither lip | info | Boxes sit flat without locking. | — |
| `stack-tongue` | both lip | error | L's tongue band `[dl.wall/2 + dl.rim.clearance, dl.wall − dl.rim.clearance]` must lie inside U's groove band `[du.wall/2, du.wall]`. | U: `wallThickness = L.wallThickness` |
| `stack-gap` | both lip | warning | `dl.rim.size ≤ du.rim.recess + 0.01`, else U rests on the lip with a gap (same wording as the `lip-gap` warning). | U: `rim.recess = dl.rim.size` |
| `stack-lid` | L has a lid | warning | U will sit on L's lid, not on its lip. Lids belong on the top box. | — |
| `inside-size` | inside | error | `reach(footprint(di, rotated), cavity(do)) ≤ −c`; the message gives the overshoot in W and D. If the straight edges fit but the corners don't, it says so. | I: width/depth shrunk by the overshoot, or I: `cornerRadius` = smallest radius that fits (bisection on `reach`) |
| `inside-compartment` | O has dividers | error | I fits in at least one rectangular compartment (`reach` against the compartment rect **and** the cavity, centred in the compartment). The message names the smallest compartment that fits, or the largest one and the overshoot. | — |
| `inside-height` | O has a lid | error | `di.maxHeight + c ≤ headroom(do)` | I: walls flat at `headroom − c` |
| `inside-height` | O no lid | info | I sticks out by `di.maxHeight − headroom(do)` mm. | — |

Tests (`tests/model/compat.test.ts`). Each fix must clear its own issue:
- Two identical "Stackable box" presets: no issues.
- Width 120 vs 118: `stack-footprint`. After `applyFix`, no issues.
- A flat-rim U on a lip L: `stack-no-recess`.
- A sloped L ("Scoop front"): `stack-level`.
- Wall 2.4 vs 1.6 with lips: `stack-tongue`.
- Lip 1.5 vs recess 1.0: `stack-gap` (warning only).
- `insertFor(O, 0.5)` gives no issues; widening it by 2 mm gives `inside-size`; an r = 0 insert of nearly full size gives `inside-size` (corners), and the radius fix clears it.
- O with a 2×1 grid: an insert sized for one compartment passes, and a 3-cell-wide one fails with `inside-compartment`.
- O with a friction lid: a tall insert gives an error; without the lid it gives info.
- A↔B cycle: `stack-structure`.
- **Geometry cross-check** (in `tests/geometry/fit.test.ts`, which uses Manifold like the stacking tests in `box.test.ts`). For 40 seeded random stack pairs and 40 insert pairs: whenever `checkProject` reports no **errors**, the mesh intersection of the placed pair is `< 0.5 mm³`. The rules must never pass what the geometry rejects.

### Task 4.4: Issues UI

- `IssuesPanel.tsx` sits under the project bar and appears only when the project has relations. It shows severity icons, messages and a **Fix** button. Fix calls `applyFix` on the project and, if the fixed box is active, `switchTo`. It counts as one undo step for that box: write it through `useBoxStore.load` when the box is active.
- Each box chip shows a red or amber dot when it has errors or warnings.
- `checkProject` runs in a `useMemo` on `project`. `derive` is cheap (no geometry), so no worker is needed.

---

## Phase 5: Project view, exact fit check, export all, drawer layout (task level)

- **Build cache** (`src/worker/client.ts`): `buildCached(params, quality)` keyed by `JSON.stringify(params)`, an LRU of 20 entries. The editor and the project view share it.
- **Project view** (`src/ui/viewer/ProjectView.tsx`, a "Box | Project" toggle in the viewport):
  - Stacks are drawn on top of each other at `z = dl.maxHeight` per level.
  - Inserts sit in O at `z = do.floor`, centred in their chosen compartment and rotated when set.
  - Unlinked boxes stand in a row.
  - Clicking a box activates it.
  - Issues highlight the boxes involved.
- **Exact check** (`geometry.worker.ts`):
  - Add `checkFit(a, b, place: { dx, dy, dz, rotateZ: 0 | 90 })`, which returns the overlap in mm³. For stacks it also checks that the upper box is held, i.e. a 1 mm sideways shift collides.
  - Move the test helper `toManifold` (`tests/geometry/box.test.ts:444`) to `src/geometry/manifold.ts` as `meshToManifold`.
  - Run it from a **Verify fit** button, and automatically 2 s after the last edit while the project view is open. It shows "Checked with the real geometry ✓" or the overlap in mm³.
- **Export all:** a zip with one 3MF per box (named `<box> ×<qty>.3mf`, each with its format-1 `design.json`) plus `<project>.boxsmith.json`.
- **Drawer layout:**
  - `project.layout = { container: { w, d, h }, items: [{ boxId, x, y, rotated }] } | null`.
  - A top-down editor reuses the divider-map drag code, with snapping to edges and to other boxes.
  - Rules: every item inside the container (`reach` with clearance); no two items overlap (rect + radius test, `gap ≥ clearance`); stack height ≤ container height.
  - **Fill gap** creates a box sized to the empty rectangle under the pointer.
  - When a layout exists, the quantity comes from the number of items.

## Phase 6: Later

- Joint editing: a `project_members(project_id, user_id, role)` table, policies through a `can_edit(project_id)` SQL function, and probably moving boxes into their own table plus Realtime.
- Whole-project versions (project name, box list and relations). Phase 3b versions single boxes.
- Linked parameters: change the footprint once for the whole stack.
- Anonymous sign-ins (save before signing up; needs CAPTCHA).
- Thumbnails rendered from the build cache.

---

## Implementation log (2026-12-08 – 2026-12-09)

- **Branch:** `projects-phase-1`
- **Status:** Phase 1 complete · Phase 2 complete · Phase 3 complete (Tasks 3.0–3.5) · Phase 3b complete (Tasks 3b.1–3b.3)

### Phase 1 completed (`5aa4e74`..`0dc9d76`)
- `src/model/project.ts` & `tests/model/project.test.ts`: Zod `ProjectSchema` (`PROJECT_FORMAT = 2`, `MAX_BOXES = 50`), `parseProject` wrapping bare params and format-1 3MF `design.json`, `isNewerFormat` guard, control-char/lone-surrogate stripping in `cutName`.
- `src/model/urlState.ts`: compressed `#P=` links (`encodeProject`, `decodeProject`, `projectFromHash`, `projectShareUrl`) with size/inflate-bomb caps and backward-compatible `#p=` loading.
- `src/store/useBoxStore.ts`, `src/store/useProjectStore.ts`, `src/store/bootstrap.ts`, `src/store/storageKeys.ts`, `tests/store/project.test.ts`: per-box parked `UndoHistory`, project-wide printer updates without polluting undo history, `localStorage` autosave + `boxsmith:project:previous` / `boxsmith:project:newer` safeguards, and clearing `openedFromLink` on direct edits or `openProject`.
- `src/ui/project/ProjectBar.tsx`, `src/ui/panel/Panel.tsx`, `src/styles.css`: project name input, dismissible notice banner, `role="tablist"` box chips with keyboard navigation, inline double-click/`F2` rename, `+` menu (blank / duplicate), and active chip `⋯` menu (rename, duplicate, quantity `−`/`+` keeping menu open, delete).
- `src/export/download.ts`, `tests/export/download.test.ts`, `src/ui/Toolbar.tsx`, `README.md`: `.boxsmith.json` Save/Open, `#P=` Share, box-name-prefixed STL/3MF/slicer filenames for multi-box projects, **New project** option in Presets, and active-box-only Reset.

### Backend pivot & Phase 2 completed (`91c914f`..`1d66b33`)
- **Why we pivoted:** Creating the `boxsmith` project in Supabase hit the per-user 2-active-free-project limit across organizations where `kreatiff` is an owner/admin (`MusicLeagueData` and `ScriptRelay`), in addition to Supabase Free's 7-day inactivity pause. Switched to **Cloudflare Workers + D1 + Better Auth** (5M reads/day, 100k writes/day, 5 GB storage on Free, never pauses, same-origin Worker alongside static assets).
- **D1 & Wrangler (`d6bce58`, `1d66b33`):** Uninstalled `@supabase/supabase-js`, installed `better-auth` (`^1.7.30`), removed temporary `supabase/` scaffolding, created D1 database `boxsmith` in Oceania (`oc`, ID `26cf7c2a-84ae-42a5-8b5e-ea33b4cc42fc`), added `migrations/0001_init.sql` (Better Auth `user`, `session`, `account`, `verification` tables + `projects` table + `projects_limit` 500-per-user trigger) and applied it both **locally** and **remotely**, generated `worker-configuration.d.ts`, and configured `wrangler.jsonc` (`compatibility_date: "2026-12-08"`, `nodejs_compat`, `assets.run_worker_first: ["/api/*"]`, `observability`).
- **Worker API (`ecb61f3`):** Added `worker/index.ts`, `worker/auth.ts`, `worker/email.ts`, `worker/env.ts`, `worker/tsconfig.json`, Vite `/api` proxy (`vite.config.ts`), `dev:api`/`cf-typegen`/dual `typecheck` scripts (`package.json`), gitignored `.dev.vars`, and `tests/worker/auth.test.ts`. Supports email + password (10+ chars, letters + digits), email verification, magic link, password reset, Google OAuth (when configured), Cloudflare Turnstile (`x-captcha-response`), `deleteUser`, and Resend email delivery (logging structured dev emails locally when `RESEND_API_KEY` is unset).
- **Client Auth & UI (`4a635ef`):** Added zero-dependency `src/cloud/auth.ts`, `src/store/useAuthStore.ts`, `src/store/bootstrap.ts` startup check (`boxsmith:auth:hint` so signed-out visitors make 0 `/api/auth/*` calls on load), `src/ui/account/{AccountMenu,SignInDialog,NewPasswordDialog,TurnstileWidget}.tsx`, `.env.production` (`VITE_CLOUD_ENABLED=true`), and `tests/store/auth.test.ts`.

### Phase 3 completed (`8bc2944`, `99aa59d`..HEAD)
- **Task 3.0 Hardening (`8bc2944` & `99aa59d`):** Added worker rate-limit persistence (`migrations/0002_rate_limit.sql`), Turnstile & trusted-origin enforcement, email fail-closed guards outside local dev, `worker/projects.ts` D1 project CRUD/sharing routes with owner isolation & 500-project trigger, and client `src/cloud/projects.ts` + `src/cloud/autosave.ts` + `src/cloud/sync.ts`. Audited Task 3.2 in `99aa59d`, removed scratch test file, refreshed auth session on 404 / before `saveMineAsCopy`, and prevented double-save flush retries while offline.
- **Task 3.3 My projects dialog & SVG footprints (`3aec179`):** Extended `listProjects` with `firstBoxParams` for inline SVG box footprint thumbnails (`src/model/footprint.ts`, `src/ui/project/FootprintThumb.tsx`), and added `src/ui/account/ProjectsDialog.tsx` with New project, `.json`/`.3mf` Import, Open, inline Rename, Duplicate, Share / Copy link / Stop sharing, and Delete.
- **Task 3.4 Read-only shared view (`5c349d7`):** Added `/s/<shareId>` loading and `"This project is no longer shared."` 404 gate in `src/cloud/sync.ts`, disabled editing controls & undo shortcuts while viewing a shared link (`Panel.tsx`, `Toolbar.tsx`, `App.tsx`), added `.shared-banner` in `ProjectBar.tsx` with **Make a copy** (creates a cloud project when signed in or backs up local state and opens locally when signed out) and **Local**.
- **Task 3.5 Account deletion, export-all zip & privacy (`ff6dbf8`):** Added `signUp` capability & `503 EMAIL_NOT_CONFIGURED` guard when email verification is enabled without email delivery (`worker/index.ts`, `SignInDialog.tsx`), `src/cloud/exportAll.ts` (`Download all projects` `.zip` in `ProjectsDialog`, `AccountMenu`, and `DeleteAccountDialog`), `DeleteAccountDialog` + `setAfterAccountDelete` cleanup hook (`useAuthStore.ts`, `sync.ts`), and updated `README.md` privacy/workflow copy.

### Phase 3b completed (`746bdbb`, `37bf675`..HEAD)
- **Task 3b.1 Rules & change describer (`746bdbb`):** Added pure snapshot timing/dedup/prune rules (`src/history/rules.ts`) and human-readable parameter diff formatting (`src/history/describe.ts`), plus `tests/history/{rules,describe}.test.ts`.
- **Task 3b.2 Storage & Worker API (`37bf675`):** Added `migrations/0003_box_versions.sql`, D1 owner-scoped version endpoints including batch upload and 100-named / 200-auto caps (`worker/versions.ts`, `worker/projects.ts`), IndexedDB `localVersionStore` with 30-day orphan cleanup (`src/history/localStore.ts`), `localId` + backup localId tracking (`useProjectStore.ts`, `bootstrap.ts`, `sync.ts`), `cloudVersionStore` + save-to-account migration upload (`src/history/cloudStore.ts`, `src/history/store.ts`), and `tests/history/localStore.test.ts` + `tests/worker/versions.test.ts`.
- **Task 3b.3 Recorder, preview & History UI (`HEAD`):** Added `src/history/recorder.ts` (edit/leave/hidden/restore triggers, offline retry queue, full-quality preview builds), viewport preview banner & History slide-over (`src/ui/history/VersionBanner.tsx`, `src/ui/history/HistoryPanel.tsx`), **History** button (`ProjectBar.tsx`), read-only enforcement while previewing (`Panel.tsx`, `Toolbar.tsx`, `App.tsx`, `Viewport.tsx`, `useViewStore.ts`), and `tests/history/recorder.test.ts`.

### Verification run so far
- `npm test`: **10 test files, 190 tests passed** (includes `tests/model/project.test.ts`, `tests/store/project.test.ts`, `tests/export/download.test.ts`, `tests/worker/auth.test.ts`, `tests/store/auth.test.ts`, and geometry/3MF suites).
- `npm run build` (`tsc -b && tsc --noEmit -p worker/tsconfig.json && vite build`): clean with 0 errors.
- `npx wrangler deploy --dry-run`: packaged Worker + static Assets (`env.DB` + `env.ASSETS`) cleanly.
- Browser E2E checks against `http://localhost:5173/` (`vite` + `wrangler dev` + local D1): verified Phase 1 project/chip/undo/share-link persistence flows and Phase 2 signed-out zero-auth-call startup, account creation, `HttpOnly` cookie persistence across reload, password change, sign-out, error mapping, and sign-in with 0 console/page errors.

### Remaining setup before production `npm run deploy`
- Apply `migrations/0002_rate_limit.sql` and `migrations/0003_box_versions.sql` to the remote D1 before deploying (`npx wrangler d1 migrations apply boxsmith --remote`); both are applied locally. Without `rateLimit` every `/api/auth/*` request fails, and without `box_versions` cloud box history requests fail.
- Set these Wrangler secrets before deploying to `boxsmith.1pod.top`:
  - `BETTER_AUTH_SECRET` (required)
  - `RESEND_API_KEY` and optional `EMAIL_FROM` (for verification, magic links, and password resets; needs SPF/DKIM on `1pod.top`). Without it, email fails closed outside local dev: the magic-link, send-verification-email and password-reset routes return `503 EMAIL_NOT_CONFIGURED` up front, `/api/auth/capabilities` reports `email: false` so the sign-in dialog hides those links, and no link is logged.
  - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (optional; callback `https://boxsmith.1pod.top/api/auth/callback/google`)
  - `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (optional bot protection)
- **Deploy gate (I3).** Workers Builds deploys on every push to `master`, so `migrations/0002_rate_limit.sql` must be applied to the remote D1 before this branch reaches `master`, or the deploy command becomes `npx wrangler d1 migrations apply boxsmith --remote && npx wrangler deploy`. The user decides which.
- **Before launch (M12).** Add a per-user rate limit on project writes (a Workers Rate Limiting binding or a WAF rule).
- **Before launch: password-reset timing.** With Resend configured, a reset for an existing account waits for the Resend call, so it answers more slowly than one for an unknown address. Fix it by passing `ctx.waitUntil` as Better Auth's `advanced.backgroundTasks.handler`, or by giving that route a minimum response time.
- **Rate limits are per IP (M2).** Better Auth keys its limits on `cf-connecting-ip`, so 5 sign-ins per minute can be tight for people behind a shared NAT (an office, a school, carrier-grade NAT). Session checks (`/get-session`) are not counted.
- Local dev runs both servers together (`npm run dev:api` and `npm run dev`) using gitignored `.dev.vars` (`REQUIRE_EMAIL_VERIFICATION=false` for local testing without an inbox). `dev:api` passes `--infer-origin-from-routes=false`: otherwise `wrangler dev` rewrites `request.url` to the custom-domain route (`http://boxsmith.1pod.top`), the Worker no longer looks local, and the localhost origins are not trusted.

## Rollout and verification checklist

- [x] Phase 1 ships on its own; nobody needs an account. Old `#p=` links, old `.json` saves and old 3MFs all still open (covered by tests).
- [x] The cloud UI is hidden unless `VITE_CLOUD_ENABLED=true` is set, so forks and local builds behave as before.
- [x] Worker auth & owner-isolation tests pass before enabling `VITE_CLOUD_ENABLED=true` in `.env.production`.
- [x] Signed-out visitors make zero `/api/auth/*` calls on page load (check the network panel on a fresh profile).
- [ ] Production auth redirects work on `boxsmith.1pod.top` and on `localhost:5173`.
- [ ] Set Wrangler secrets (`BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`) before deploying.

## Self-review

- **Coverage:**
  - Cloud saving as JSON text → D1, Phase 2–3.
  - Multi-user accounts → D4–D6, Phase 2–3.
  - Multi-box projects → Phase 1.
  - Compatibility checks for stacking, inserts and drawer layout → Phase 4 and Phase 5, with the geometry cross-check in Phase 5.
  - Box version history → Phase 3b.
  - Google, magic link and password sign-in → Phase 2.
  - The user's "JSON or URL" question → D1.
- **Names used across phases:** `parseProject`, `projectFromParams`, `newBoxId`, `ProjectBox`, `switchTo`, `History`, `openProject`, `checkProject`, `applyFix`, `reach`, `cavity`, `footprint`, `headroom`, `compartments`, `insertFor` and `boxToStackOn` are each defined once, above, and keep that name wherever they are used.
- **Deliberately not specified yet:** the exact UI copy and CSS for Phases 2–5, and the drawer editor's interactions. These are written into the step-by-step plan for each phase once the open questions are answered.
