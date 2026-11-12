import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import { MAX_IMAGE_BYTES } from "./artifacts";

export function publicAddress(ip: string): boolean {
  // Only globally routable IPv4, and global-unicast IPv6. Mapped IPv4 is rejected.
  if (isIP(ip) === 6) return /^[23][0-9a-f]{3}:/i.test(ip) && !/^2001:(?:db8|0):/i.test(ip) && !/^2002:/i.test(ip);
  if (isIP(ip) !== 4) return false;
  const [a,b] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && [0, 168].includes(b)) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && [18,19,51].includes(b)) || (a === 203 && b === 0));
}
/** Provider-supplied URLs never receive credentials. Pin validated DNS per hop. */
export async function downloadPublicImage(raw: string, signal: AbortSignal, hops = 0): Promise<Buffer> {
  signal.throwIfAborted();
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || hops > 4) throw new Error("The image URL must use public HTTPS without credentials.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw new Error("The image URL does not point to a public server.");
  const address = addresses[0];
  return new Promise((resolve, reject) => {
    const req = get(url, { signal, lookup: (_host, options, callback) => {
      if (options.all) callback(null, [address]); else callback(null, address.address, address.family);
    } }, response => {
      if ([301,302,303,307,308].includes(response.statusCode || 0) && response.headers.location) {
        response.destroy(); downloadPublicImage(new URL(response.headers.location, url).href, signal, hops + 1).then(resolve, reject); return;
      }
      if (response.statusCode !== 200) { response.destroy(); reject(new Error(`Image download returned HTTP ${response.statusCode}.`)); return; }
      let bytes = 0; const chunks: Buffer[] = [];
      response.on("data", chunk => { bytes += chunk.length; if (bytes > MAX_IMAGE_BYTES) response.destroy(new Error("Image exceeds 24 MiB.")); else chunks.push(chunk); });
      response.on("end", () => resolve(Buffer.concat(chunks))); response.on("error", reject);
    });
    req.on("error", reject);
  });
}
