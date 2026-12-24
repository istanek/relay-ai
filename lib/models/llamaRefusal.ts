import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Why llama.cpp refuses a model: which of its lines say so, and whether a build knows a model's type before gigabytes
 * of it are downloaded.
 *
 * Owner's report of 2026-12-24: a 54.5 GiB GGUF made for another program (its type is "mistral5") was downloaded and
 * did not load. The dialog showed the last two lines, "failed to load model" twice; the cause stood above them.
 */

/** Colours llama-server writes around its prefix. */
const COLOUR_RE = /\u001b\[[0-9;]*m/g;
/** Lines from llama-server worth keeping while it decides whether to start. */
const COMPLAINT_RE = /error|failed|invalid|unknown|unrecognized|out of memory|allocat|CUDA|assert|fatal/i;
/** The ones that actually say why it refused. */
const FATAL_RE = new RegExp(["invalid ggml type", "error loading model", "failed to load", "unknown argument", "unrecognized",
  "out of memory", "cuda.*error", "failed.*alloc", "assert", "fatal"].join("|"), "i");
/** The ones that only say that it did: every caller up the stack adds one after the cause. */
const CONSEQUENCE_RE = /failed to load model|exiting due to/i;
/** llama-server prefixes every line with a timestamp, level and source; the server's own lines name the part as well. */
const PREFIX_RE = /^\S+\s+[EWI]\s+(?:[^\s:]+\s+)?\S+:\s*/;

/** A line of stderr as it is kept, or "" when it is not a complaint. */
export function complaint(line: string): string {
  const plain = line.replace(COLOUR_RE, "").trim();
  return COMPLAINT_RE.test(plain) ? plain.slice(-1000) : "";
}

/** The type a refused model has, when that is what llama.cpp did not know. */
export const refusedArchitecture = (complaints: string[]): string | undefined =>
  complaints.map(line => line.match(/unknown model architecture: '([^']{1,100})'/)?.[1]).find(Boolean);

/** The last two different lines that name a cause; without one, the last two there are. */
export function refusalReason(complaints: string[]): string {
  const fatal = complaints.filter(line => FATAL_RE.test(line)), causes = fatal.filter(line => !CONSEQUENCE_RE.test(line));
  const lines = (causes.length ? causes : fatal.length ? fatal : complaints).map(line => line.replace(PREFIX_RE, ""));
  return [...new Set(lines)].slice(-2).join(" ");
}

const engine = (release?: string) => `The installed llama.cpp${release ? ` (${release})` : ""}`;
const ORIGIN = "The file may be made for another program or for a newer llama.cpp.";
/** Said when a load was refused for the model's type. */
export const unknownArchitectureFailure = (model: string, architecture: string, release?: string) =>
  `${model} would not load. ${engine(release)} does not know its model type, "${architecture}". ${ORIGIN} ${UNKNOWN_ARCHITECTURE_STEPS.join(" ")}`;
/** Said before a download, from the header of the file and the engine that is installed. */
export const UNKNOWN_ARCHITECTURE_TITLE = "The installed llama.cpp cannot load this model";
export const unknownArchitectureReason = (architecture: string, release?: string) =>
  `${engine(release)} does not know this file's model type, "${architecture}", and would refuse to load it. ${ORIGIN}`;
export const UNKNOWN_ARCHITECTURE_STEPS = [
  "Choose a GGUF of this model from another publisher.",
  "If Local models offers a llama.cpp update, a newer build may know this type.",
];

/** Types every llama.cpp of the last years knows: a library without them is not read the way this expects. */
const COMMON_TYPES = ["llama", "qwen2", "gemma"];
const LIBRARY_RE = /^(?:lib)?llama\.(?:dll|dylib|so(?:\.\d+)*)$/i;
/** Far above any build seen (4 MB as a library); a larger file is not read into memory for this. */
const LIBRARY_LIMIT = 512 * 1024 ** 2;
const typeName = (name: string) => Buffer.from(`${name}\0`);
const answers = new Map<string, boolean>();

/**
 * Whether the llama.cpp beside this llama-server knows a model type; null when that cannot be told.
 *
 * There is no option that lists the types. Their names are strings in the library (or in the program, when it is built
 * as one file), next to the message a refused load gives. A name that merely ends another string counts as known, so a
 * mistake here leaves out a warning and never makes one up.
 */
export async function engineKnowsArchitecture(server: string, architecture: string): Promise<boolean | null> {
  if (!/^[\w.-]{1,100}$/.test(architecture)) return null;
  try {
    const folder = dirname(server), libraries = (await readdir(folder)).filter(name => LIBRARY_RE.test(name)).sort();
    for (const name of [...libraries, basename(server)]) {
      const path = join(folder, name), info = await stat(path);
      if (!info.isFile() || info.size > LIBRARY_LIMIT) continue;
      const key = `${path}|${info.size}|${info.mtimeMs}|${architecture}`, kept = answers.get(key);
      if (kept !== undefined) return kept;
      const library = await readFile(path);
      if (!library.includes("unknown model architecture") || !COMMON_TYPES.every(type => library.includes(typeName(type)))) continue;
      const known = library.includes(typeName(architecture));
      if (answers.size >= 64) answers.delete(answers.keys().next().value!);
      answers.set(key, known);
      return known;
    }
  } catch { /* Not installed yet, or not readable: nothing is claimed. */ }
  return null;
}
