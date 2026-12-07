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

/** e.g. box_120x80_h50.stl or box_120x80_h30-90.stl */
export function exportFilename(p: BoxParams, ext: string): string {
  const d = derive(p);
  const r = (n: number) => Math.round(n * 10) / 10;
  const h = d.minHeight === d.maxHeight ? `${r(d.maxHeight)}` : `${r(d.minHeight)}-${r(d.maxHeight)}`;
  return `box_${r(d.outerW)}x${r(d.outerD)}_h${h}.${ext}`;
}
