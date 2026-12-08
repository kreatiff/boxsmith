export function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers: h });
}

/** Error body shape read by the browser clients (`src/cloud/*.ts`): `{ code, message }`. */
export function apiError(status: number, code: string, message: string, headers?: HeadersInit): Response {
  return json({ code, message }, status, headers);
}

/**
 * Better Auth's 429 body has no `code`; give it the one the client maps to "Too many attempts". The response's own
 * headers (`X-Retry-After` and any others) are kept, plus the standard `Retry-After`.
 */
export function withRateLimitCode(res: Response): Response {
  if (res.status !== 429) return res;
  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  headers.set('Content-Type', 'application/json');
  headers.set('Retry-After', res.headers.get('X-Retry-After') ?? '60');
  return new Response(
    JSON.stringify({ code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Please try again later.' }),
    { status: 429, headers },
  );
}
