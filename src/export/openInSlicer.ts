export type Slicer = 'bambustudio' | 'orcaslicer' | 'prusaslicer';

/** First entry is the default. */
export const SLICERS: { id: Slicer; label: string }[] = [
  { id: 'bambustudio', label: 'Bambu Studio' },
  { id: 'orcaslicer', label: 'OrcaSlicer' },
  { id: 'prusaslicer', label: 'PrusaSlicer' },
];

/** Base URL of the boxsmith-share worker. Unset means the feature is off. */
export const SHARE_ENDPOINT: string | undefined = import.meta.env.VITE_SHARE_ENDPOINT?.replace(/\/+$/, '') || undefined;

export function slicerUrl(slicer: Slicer, fileUrl: string): string {
  return `${slicer}://open?file=${encodeURIComponent(fileUrl)}`;
}

/** Uploads a 3MF to the share worker and returns its short-lived public URL. */
export async function uploadForSlicer(data: Uint8Array, filename: string, endpoint = SHARE_ENDPOINT): Promise<string> {
  if (!endpoint) throw new Error('Open in slicer is not configured');
  const res = await fetch(`${endpoint}/upload?name=${encodeURIComponent(filename)}`, {
    method: 'PUT',
    body: data as BodyInit,
  });
  if (!res.ok) throw new Error(`Upload failed (${res.status})`);
  const { url } = (await res.json()) as { url?: string };
  if (!url) throw new Error('Upload failed (bad response)');
  return url;
}

export function launchSlicer(slicer: Slicer, fileUrl: string) {
  // An anchor click is more reliable than assigning location after an await.
  const a = document.createElement('a');
  a.href = slicerUrl(slicer, fileUrl);
  document.body.appendChild(a);
  a.click();
  a.remove();
}
