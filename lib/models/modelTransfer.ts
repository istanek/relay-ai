/**
 * One model file, from the server to the staging folder, in as many pieces as the line needs.
 *
 * A large model takes hours. Until 2026-12-24 a connection that broke once ended the download and its files were removed,
 * so the next try began at zero. Now a broken connection is made again and the server is asked for the rest (a Range
 * request), and a file that is there in part when the transfer starts (the app was closed, the download was paused) is
 * read through once and continued from its end. The digest of the repository's manifest is still checked over the whole
 * file, whatever pieces it came in: a part that does not belong to the file cannot become a model.
 */
import { createHash, type Hash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { wait } from "../platform/limits";

export type TransferFile = { path: string; bytes: number; sha256?: string; blobId?: string };
export type Transfer = {
  file: TransferFile;
  /** The absolute path of the staged file. Asked again before every use, because it checks each time that the path is
   * still inside the model folder: hours pass here, and a folder can be replaced by a link meanwhile. */
  target: () => string;
  /** The server's answer with the file from this byte on. Throws ConnectionLost for a failure that may pass. */
  request: (from: number) => Promise<Response>;
  signal: AbortSignal;
  /** Bytes of the file that are here and read; falls back to 0 when the server starts the file again. */
  onBytes: (count: number) => void;
  /** checking: a part from before is read through. waiting: the connection broke and the next try is due soon. */
  onState?: (state: "checking" | "receiving" | "waiting") => void;
};

/** The line or the server failed in a way that may pass: the transfer asks again. */
export class ConnectionLost extends Error {}
/** What arrived is not the file of the manifest. */
class WrongFile extends Error {}

/** How long to wait before each new try, in ms; the count starts again whenever a new byte arrived. After the last one the
 * download ends and keeps what it has. Together almost two minutes: a router that restarts, not a night offline. */
export const RECONNECT_DELAYS = [1_000, 5_000, 15_000, 30_000, 60_000];

/** The digest the manifest has for a file: SHA-256 for a large one, else git's own of the blob. */
const digestOf = (file: TransferFile): Hash => file.sha256 ? createHash("sha256") : createHash("sha1").update(`blob ${file.bytes}\0`);

/** Size of a staged file; undefined when there is none. A link or a folder under its name is refused. */
export function stagedSize(path: string): number | undefined {
  try {
    const info = lstatSync(path);
    if (!info.isFile()) throw new Error("A staged model file must be a regular file.");
    return info.size;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export async function transferFile(transfer: Transfer): Promise<void> {
  const { file, target, signal, onBytes, onState } = transfer;
  signal.throwIfAborted();
  let digest = digestOf(file), count = 0;
  const present = stagedSize(target()) ?? 0;
  if (present && present <= file.bytes) { // A longer one is not a part of this file: it is written anew.
    onState?.("checking");
    for await (const chunk of createReadStream(target(), { signal, highWaterMark: 4 * 1024 * 1024 }) as AsyncIterable<Buffer>) {
      digest.update(chunk); count += chunk.length; onBytes(count);
    }
  }
  onState?.("receiving");
  let furthest = count, tries = 0;
  try {
    while (count < file.bytes || !file.bytes) {
      try { await receive(); break; }
      catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ConnectionLost)) throw error;
        // Measured by the furthest byte: a server that starts the file again each time is not getting anywhere.
        if (count > furthest) { furthest = count; tries = 0; }
        if (tries >= RECONNECT_DELAYS.length) throw error;
        onState?.("waiting");
        await wait(RECONNECT_DELAYS[tries++], signal);
      }
    }
    // A body that ended without an error is the server's whole answer, so a file that is short by then is a wrong file.
    const expected = file.sha256 || file.blobId;
    if (count !== file.bytes || expected && digest.digest("hex") !== expected) throw new WrongFile(`Integrity check failed for ${file.path}.`);
  } catch (error) {
    // Continuing from wrong bytes could never end well: the next try takes this file from its start.
    if (error instanceof WrongFile) await unlink(target()).catch(() => {});
    throw error;
  }

  async function receive() {
    const response = await transfer.request(count), body = response.body;
    if (!body) throw new Error("Download returned no content.");
    let handle: FileHandle;
    try {
      if (count && response.status !== 206) { digest = digestOf(file); count = 0; onBytes(0); } // It sends the whole file.
      else if (count && !continuesAt(response, count, file.bytes)) throw new Error("The server continued the file at another place.");
      // Opened only now: the folder is looked at again after the wait for the server, right before anything is written.
      handle = await openPart(target(), count);
    } catch (error) { await body.cancel().catch(() => {}); throw error; }
    onState?.("receiving");
    const reader = body.getReader();
    try {
      for (;;) {
        const piece = await reader.read().catch((error: unknown) => {
          signal.throwIfAborted();
          throw new ConnectionLost("The connection to the server was lost.", { cause: error });
        });
        if (piece.done) return;
        signal.throwIfAborted();
        if (count + piece.value.length > file.bytes) throw new WrongFile("Download is larger than the repository manifest.");
        await handle.writeFile(piece.value);
        digest.update(piece.value); count += piece.value.length; onBytes(count);
      }
    } finally { await reader.cancel().catch(() => {}); await handle.close(); }
  }
}

/** From 0 always a new file, never one that somebody else put there; otherwise the end of the part that was read. */
async function openPart(path: string, from: number): Promise<FileHandle> {
  if (from) return open(path, "a");
  if (stagedSize(path) !== undefined) await unlink(path);
  return open(path, "wx");
}
/** The answer to a Range request: the place the server continues at, and the size it believes the file has. */
function continuesAt(response: Response, from: number, bytes: number): boolean {
  const range = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(response.headers.get("content-range") ?? "");
  return Boolean(range) && Number(range![1]) === from && (range![2] === "*" || Number(range![2]) === bytes);
}
