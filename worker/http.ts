export function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers: h });
}

/** Error body shape read by the browser clients (`src/cloud/*.ts`): `{ code, message }`. */
export function apiError(status: number, code: string, message: string, headers?: HeadersInit): Response {
  return json({ code, message }, status, headers);
}
