import { parseParams, type BoxParams } from './schema';

const toB64Url = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromB64Url = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/** Params → compact base64url string for `#p=…`. */
export function encodeParams(p: BoxParams): string {
  return toB64Url(JSON.stringify(p));
}

/** Parse a share string; returns null when it is not valid (bad values fall back to defaults via the schema). */
export function decodeParams(s: string): BoxParams | null {
  try {
    return parseParams(JSON.parse(fromB64Url(s)));
  } catch {
    return null;
  }
}

export function paramsFromHash(hash: string): BoxParams | null {
  const m = /[#&]p=([A-Za-z0-9_-]+)/.exec(hash);
  return m ? decodeParams(m[1]) : null;
}

export function shareUrl(p: BoxParams, base = location.href.split('#')[0]): string {
  return `${base}#p=${encodeParams(p)}`;
}
