import { strToU8, zipSync } from 'fflate';
import { downloadBlob, projectFilename } from '../export/download';
import type { Project } from '../model/project';
import { listProjects, loadProject } from './projects';

/** Deduplicate filenames inside the export archive (e.g. `Desk.boxsmith.json`, `Desk_2.boxsmith.json`). */
function uniqueFilename(baseName: string, seen: Set<string>): string {
  const stem = baseName.replace(/\.boxsmith\.json$/i, '');
  let candidate = baseName;
  let n = 2;
  while (seen.has(candidate.toLowerCase())) {
    candidate = `${stem}_${n++}.boxsmith.json`;
  }
  seen.add(candidate.toLowerCase());
  return candidate;
}

/** Package an array of projects into a zip archive of `.boxsmith.json` files. */
export function buildProjectsZip(projects: Project[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const seen = new Set<string>();
  for (const p of projects) {
    const filename = uniqueFilename(projectFilename(p.name), seen);
    files[filename] = strToU8(JSON.stringify(p, null, 2));
  }
  return zipSync(files, { level: 6 });
}

/** Fetch all of the signed-in user's cloud projects and download them as a single zip archive. */
export async function downloadAllProjects(): Promise<{ count: number }> {
  const summaries = await listProjects();
  if (summaries.length === 0) return { count: 0 };

  const loaded: (Project | null)[] = new Array(summaries.length).fill(null);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, summaries.length) }, async () => {
    while (cursor < summaries.length) {
      const i = cursor++;
      const row = await loadProject(summaries[i].id);
      if (row) loaded[i] = row.project;
    }
  });
  await Promise.all(workers);

  const projects = loaded.filter((p): p is Project => p !== null);
  if (projects.length === 0) return { count: 0 };

  const date = new Date().toISOString().slice(0, 10);
  downloadBlob(buildProjectsZip(projects) as BlobPart, `boxsmith-projects-${date}.zip`, 'application/zip');
  return { count: projects.length };
}
