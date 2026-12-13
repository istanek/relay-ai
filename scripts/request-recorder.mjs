#!/usr/bin/env node
/**
 * A recording proxy between the app and a model server: every request passes through unchanged, and each chat
 * request's body is saved as it went on the wire, for scripts/request-replay.mjs.
 *
 *   node scripts/request-recorder.mjs --to http://192.168.1.20:8080 --out D:\relay-requests [--port 3990]
 *
 * Then give the connection in Relay AI the address http://127.0.0.1:3990 with the same path as before (…/v1), use the
 * app as usual, and stop the recorder with Ctrl+C. Put the connection's own address back afterwards.
 *
 * What is saved, one file per chat request: the path, the request body, and the response's status, size and times. A
 * body holds the whole conversation, the persona and the tool list, so the folder must be outside the repository. What
 * is never saved: any header, so no key, and no response text. The proxy listens on this computer only.
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RECORDING_SCHEMA } from "./request-replay-core.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Headers that describe one connection or one encoding of a body, which the proxy makes anew on each side. */
const HOP = new Set(["host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "content-length", "accept-encoding", "content-encoding", "upgrade"]);
const CHAT = /\/chat\/completions$/;

/** Inside the repository only the ignored tests/.tmp may hold recordings, which is where the tests put theirs. */
export function outsideRepository(folder) {
  const within = relative(repository, resolve(folder)).replaceAll("\\", "/");
  return within.startsWith("..") || isAbsolute(within) || /^tests\/\.tmp(\/|$)/.test(within);
}

/** Starts the proxy. to: the model server (its origin is used; the path comes from each request). Resolves to its address and a close(). */
export async function startRecorder({ to, out, port = 3990, log = () => {} }) {
  const origin = new URL(to).origin;
  if (!outsideRepository(out)) throw new Error("A recording holds whole conversations: choose a folder outside the repository.");
  mkdirSync(out, { recursive: true });
  let count = readdirSync(out).filter(name => /^request-\d+\.json$/.test(name)).length;
  const server = createServer(async (request, response) => {
    const started = performance.now(), chunks = [];
    try {
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks), path = request.url ?? "/";
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !HOP.has(name.toLowerCase())));
      const upstream = await fetch(new URL(path, origin), { method: request.method, headers, body: ["GET", "HEAD"].includes(request.method ?? "GET") ? undefined : body,
        signal: AbortSignal.timeout(30 * 60 * 1000) });
      response.writeHead(upstream.status, Object.fromEntries([...upstream.headers].filter(([name]) => !HOP.has(name.toLowerCase()))));
      let bytes = 0, firstMs = null;
      if (upstream.body) for await (const chunk of upstream.body) {
        firstMs ??= Math.round(performance.now() - started);
        bytes += chunk.length;
        response.write(chunk);
      }
      response.end();
      if (request.method !== "POST" || !CHAT.test(path.split("?")[0])) return;
      let parsed; try { parsed = JSON.parse(body.toString("utf8")); } catch { return; }
      // Counted on, never reused: a recording is not written over.
      let file; do { file = join(out, `request-${String(++count).padStart(4, "0")}.json`); } while (existsSync(file));
      writeFileSync(file, JSON.stringify({ schema: RECORDING_SCHEMA, at: new Date().toISOString(), path, body: parsed,
        response: { status: upstream.status, ms: Math.round(performance.now() - started), firstMs, bytes } }, null, 2) + "\n");
      log(`${file}: ${parsed.model ?? "no model named"}, ${Array.isArray(parsed.messages) ? parsed.messages.length : 0} messages, `
        + `${Array.isArray(parsed.tools) ? parsed.tools.length : 0} tools, status ${upstream.status}`);
    } catch (error) {
      if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain" });
      response.end(`The recorder could not reach the model server: ${error?.name === "TimeoutError" ? "timeout" : "no answer"}`);
    }
  });
  await new Promise((accept, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", accept); });
  return { url: `http://127.0.0.1:${server.address().port}`, async close() { const closed = new Promise(accept => server.close(accept)); server.closeAllConnections(); await closed; } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), option = name => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
  const usage = "node scripts/request-recorder.mjs --to <model server URL> --out <folder outside the repository> [--port 1024..65535]";
  const to = option("--to"), out = option("--out"), port = Number(option("--port") ?? 3990);
  if (!to || !out || !Number.isInteger(port) || port < 1024 || port > 65535 || args.some((arg, index) => arg.startsWith("--") ? !["--to", "--out", "--port"].includes(arg) : !args[index - 1]?.startsWith("--"))) {
    console.error(usage); process.exit(2);
  }
  let target; try { target = new URL(to); } catch { console.error("--to is not a URL."); process.exit(2); }
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) { console.error("Use an HTTP(S) URL without credentials in it."); process.exit(2); }
  try {
    const recorder = await startRecorder({ to, out, port, log: line => console.log(line) });
    console.log(`Recording chat requests sent to ${recorder.url}${target.pathname.replace(/\/$/, "")} and passing them to ${target.origin}. Ctrl+C stops it.`);
    process.on("SIGINT", async () => { await recorder.close(); process.exit(0); });
  } catch (error) { console.error(error.message); process.exit(2); }
}
