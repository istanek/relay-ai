/** Address identity is independent of model loading and the tool catalog. */
export const llamaPort = () => Number(process.env.LLAMA_PORT ?? 8080);
export const llamaBaseUrl = () => `http://127.0.0.1:${llamaPort()}/v1`;
export function normalizedLocalUrl(value: string) {
  const url = new URL(value);
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url.href.replace(/\/+$/, "");
}
/** The exact managed endpoint, regardless of whether its server is running. */
export function isLocalServerUrl(baseUrl: string): boolean {
  try { return normalizedLocalUrl(baseUrl) === normalizedLocalUrl(llamaBaseUrl()); } catch { return false; }
}
