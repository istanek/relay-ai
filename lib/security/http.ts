/** Next may normalize request.url to localhost; Host retains the browser-facing authority. */
export function sameOriginJson(request: Request): boolean {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return false;
  const origin = request.headers.get("origin");
  if (!origin) return true; // Native clients are not subject to browser cross-site submission.
  try {
    const url = new URL(request.url);
    const expected = new URL(`${url.protocol}//${request.headers.get("host") || url.host}`);
    return new URL(origin).origin === expected.origin;
  } catch { return false; }
}
