import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { registeredArtifacts } from "../review/artifactRegistry";
import { knownSecretValues } from "../security/secretValues";
import type { TelegramLink } from "../storage/telegramLink";
import { imageType } from "../tools/artifacts";
import { FILE_WRITERS } from "../tools/toolRegistry";
import { resolveInside } from "../tools/workspace";
import type { AgentRun } from "../types";
import { safeTelegramText, sendTelegramFile, TelegramError, TelegramThrottled, type TelegramFile } from "./telegramApi";

const formats = new Map([
  [".png", "image/png"], [".jpeg", "image/jpeg"], [".jpg", "image/jpeg"], [".gif", "image/gif"],
  [".webp", "image/webp"], [".svg", "image/svg+xml"], [".html", "text/html"], [".htm", "text/html"],
  [".pdf", "application/pdf"], [".avif", "image/avif"], [".bmp", "image/bmp"], [".tif", "image/tiff"], [".tiff", "image/tiff"],
  [".ico", "image/vnd.microsoft.icon"], [".apng", "image/apng"], [".heic", "image/heic"],
]);
const producers = new Set([...FILE_WRITERS, "specialist", "run_command", "mcp_call"]);

// Only this command's own records, including outputs handed back by a specialist.
// Never resolve paths from the answer, a browser observation or an earlier attempt.
export function telegramFiles(run: AgentRun) {
  if (run.status !== "completed" && run.status !== "needs_review") return [];
  return registeredArtifacts(run.id).flatMap(row => {
    const mime = formats.get(extname(row.path).toLowerCase());
    if (!mime || row.temporary || !producers.has(row.producer)) return [];
    return [{ name: basename(row.path), mime, async load(): Promise<Buffer | undefined> {
      if (!row.sha256 || !row.bytes || row.bytes > 50_000_000) return;
      const handle = await open(resolveInside(row.path, run.workspace), "r");
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size !== row.bytes) return;
        // A declared command output might already have existed before this request.
        if (["run_command", "mcp_call"].includes(row.producer) && info.mtimeMs < run.started) return;
        const bytes = Buffer.alloc(row.bytes);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== row.bytes || createHash("sha256").update(bytes).digest("hex") !== row.sha256) return;
        if (["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime) && imageType(bytes).mime !== mime) return;
        return bytes;
      } finally { await handle.close(); }
    } }];
  });
}

type Output = ReturnType<typeof telegramFiles>[number];

// A complete page or drawing can be the answer itself. Leave snippets and mixed prose to the rich renderer.
export function inlineTelegramFile(answer: string): Output | undefined {
  const text = answer.trim();
  const source = /^\x60{3}(?:html|svg)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(text)?.[1].trim() ?? text;
  if (source.includes("\x60\x60\x60")) return;
  const html = /^(?:<!doctype\s+html\s*>\s*)?<html\b[\s\S]*<\/html>$/i.test(source);
  if (!html && !/^(?:<\?xml[^>]*>\s*)?<svg\b[\s\S]*<\/svg>$/i.test(source)) return;
  return { name: html ? "page.html" : "drawing.svg", mime: html ? "text/html" : "image/svg+xml",
    load: async () => Buffer.from(source) };
}

async function prepare(output: Output, token: string): Promise<TelegramFile | undefined> {
  const { name, mime } = output;
  const bytes = await output.load().catch(() => undefined);
  if (!bytes || bytes.length > 50_000_000 || safeTelegramText(name, token) !== name || bytes.includes(token)) return;
  for (const secret of knownSecretValues()) {
    if (bytes.includes(secret) || bytes.includes(JSON.stringify(secret).slice(1, -1))) return;
  }
  return { name, mime, bytes };
}

export async function deliverTelegramFiles(outputs: Output[], link: TelegramLink, signal: AbortSignal, checkpoint: () => void) {
  for (let index = link.filesDelivered ?? 0; index < outputs.length; index++) {
    signal.throwIfAborted();
    const file = await prepare(outputs[index], link.token);
    if (file) {
      await sleep(1050, undefined, { signal, ref: false });
      try { await sendTelegramFile(link.token, link.chatId, file, signal); }
      catch (error) {
        signal.throwIfAborted();
        // A timeout may already have delivered the file. Only rate limits are safe to retry.
        if (error instanceof TelegramThrottled || !(error instanceof TelegramError)) throw error;
        link.fileProblem = true;
      }
    } else link.fileProblem = true;
    link.filesDelivered = index + 1;
    checkpoint();
  }
}
