import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import { parseProject, projectFromParams, type Project } from './project';
import { parseParams, type BoxParams } from './schema';

const bytesToB64Url = (bytes: Uint8Array) => {
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const b64UrlToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const toB64Url = (s: string) => bytesToB64Url(new TextEncoder().encode(s));

const fromB64Url = (s: string) => new TextDecoder().decode(b64UrlToBytes(s));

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

/** Longest `#P=` payload (chars) and largest inflated JSON (bytes) we will accept; guards against deflate bombs. */
const MAX_LINK_CHARS = 200_000;
const MAX_INFLATED_BYTES = 2_000_000;

/** Project → deflated base64url string for `#P=…`. */
export function encodeProject(p: Project): string {
  return bytesToB64Url(deflateSync(strToU8(JSON.stringify(p)), { level: 9 }));
}

/** Null for bad base64, bad deflate, oversized input/output, bad JSON, or a newer format. */
export function decodeProject(s: string): Project | null {
  if (s.length > MAX_LINK_CHARS) return null;
  try {
    // A fixed-size output buffer bounds memory; fflate truncates (does not throw) at its end, so one spare byte tells "too big".
    const out = inflateSync(b64UrlToBytes(s), { out: new Uint8Array(MAX_INFLATED_BYTES + 1) });
    if (out.length > MAX_INFLATED_BYTES) return null;
    return parseProject(JSON.parse(strFromU8(out)));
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
