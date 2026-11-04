/** Real same-origin browser requests used by native validation drivers. A POST
 * without a body stays bodyless; the HTTP perimeter intentionally rejects even
 * an empty JSON object for commands such as Stop. */
export const browserJsonApi = (page, path, body, method = body === undefined ? 'GET' : 'POST') => page.evaluate(async ({ path, body, method }) => {
  const response = await fetch(path, { method, signal: AbortSignal.timeout(10000),
    ...(body === undefined ? { cache: 'no-store' } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const value = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${value.error || ''}`);
  return value;
}, { path, body, method });
