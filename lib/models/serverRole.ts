/** A model server named by one of the three loopback names; they are one host. */
export const loopbackName = (hostname: string): boolean => /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(hostname);

/** One model server by protocol, host and port, every loopback name as one host. No path, query or credentials are kept. */
export function serverId(input: string | URL): string {
  const url = new URL(input);
  const host = loopbackName(url.hostname) ? "loopback" : url.hostname.toLowerCase();
  return `${url.protocol}//${host}:${url.port || (url.protocol === "https:" ? "443" : "80")}`;
}
