import type { BoxParams } from '../model/schema';
import { derive } from '../model/derive';

export function downloadBlob(data: BlobPart, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Turn an arbitrary user-entered project or box name into a safe cross-platform filename stem. */
export function safeFilename(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[<>:"/\\|?*\s]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/[._]+$/g, '');
  return cleaned || fallback;
}

export function projectFilename(projectName: string): string {
  return `${safeFilename(projectName, 'project')}.boxsmith.json`;
}

/** e.g. box_120x80_h50.stl or tray_120x80_h30-90.stl */
export function exportFilename(p: BoxParams, ext: string, boxName?: string): string {
  const d = derive(p);
  const r = (n: number) => Math.round(n * 10) / 10;
  const h = d.minHeight === d.maxHeight ? `${r(d.maxHeight)}` : `${r(d.minHeight)}-${r(d.maxHeight)}`;
  const prefix = boxName === undefined ? 'box' : safeFilename(boxName, 'box');
  return `${prefix}_${r(d.outerW)}x${r(d.outerD)}_h${h}.${ext}`;
}
