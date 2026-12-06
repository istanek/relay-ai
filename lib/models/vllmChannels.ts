import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { VllmModel, VllmSettings } from "./vllmTypes";

/*
 * Release and nightly vLLM. The release environment is the one the user set up; for models no release supports yet,
 * Relay can add a nightly build of vLLM main in its own environment next to it, named "<release environment>-nightly".
 * The release environment is never changed by that. Settings > Local models > Advanced > Python executable points
 * at the environment in use, so switching is changing that path.
 */

export type VllmChannel = "release" | "nightly";
export type VllmNightly = { version: string; commit: string };
export type VllmModelSupport = { architecture: string; channel: VllmChannel; active: string | null; nightly: boolean | null;
  nightlyVllm: string | null; release: boolean | null };

const SUFFIX = "-nightly";
const NIGHTLY = /^\d+\.\d+\.\d+(?:rc\d+)?\.dev\d+\+g[0-9a-f]{7,12}$/;
export const NIGHTLY_INDEX = "https://wheels.vllm.ai/nightly/vllm/";
export const isNightlyVersion = (version: unknown): version is string => typeof version === "string" && NIGHTLY.test(version);
/** Each nightly build has its own index, so an install gets exactly the build that was reviewed. */
export const nightlyIndex = (commit: string) => {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid vLLM nightly commit.");
  return `https://wheels.vllm.ai/${commit}`;
};

/** The virtual environment a Python executable belongs to, or null for a system Python. */
export function environmentOf(python: string) {
  if (!python || !isAbsolute(python) || basename(dirname(python)) !== "bin") return null;
  const directory = dirname(dirname(python));
  return existsSync(join(directory, "pyvenv.cfg")) ? directory : null;
}

/** The release and nightly Python of the configured environment, or null when it is not a virtual environment. */
export function vllmChannels(python: string) {
  const directory = environmentOf(python);
  if (!directory) return null;
  const name = basename(python), base = directory.endsWith(SUFFIX) ? directory.slice(0, -SUFFIX.length) : "";
  const nightlyActive = Boolean(base) && environmentOf(join(base, "bin", name)) !== null;
  const release = nightlyActive ? base : directory;
  return { active: (nightlyActive ? "nightly" : "release") as VllmChannel, release: join(release, "bin", name), nightly: join(release + SUFFIX, "bin", name) };
}

export const wheelArch = (arch: string = process.arch) => arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : arch;
/** The newest build for this machine in the nightly index page (links such as ../../<commit>/vllm-<version>-cp38-abi3-…). */
export function parseNightlyIndex(html: string, arch = wheelArch()): VllmNightly | null {
  for (const match of html.matchAll(/href="(?:\.\.\/)+([0-9a-f]{40})\/vllm-([^"/]+?)-cp\d+-abi3-manylinux_\d+_\d+_([a-z][a-z0-9_]*)\.whl"/g)) {
    let version: string; try { version = decodeURIComponent(match[2]); } catch { continue; }
    if (match[3] === arch && NIGHTLY.test(version)) return { version, commit: match[1] };
  }
  return null;
}
export async function fetchLatestNightly(): Promise<VllmNightly> {
  const response = await fetch(NIGHTLY_INDEX, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`The vLLM nightly index answered ${response.status}.`);
  const found = parseNightlyIndex((await response.text()).slice(0, 1024 * 1024));
  if (!found) throw new Error(`The vLLM nightly index has no build for ${wheelArch()}.`);
  return found;
}

type Known = { key: string; vllm: string | null; architectures: Set<string>; modelTypes: Set<string> };
const known = new Map<string, Known>();
function sitePackages(python: string) {
  const directory = environmentOf(python);
  if (!directory) return null;
  try { const version = readdirSync(join(directory, "lib")).find(name => /^python3\.\d+$/.test(name));
    return version ? join(directory, "lib", version, "site-packages") : null; } catch { return null; }
}
/**
 * What an environment's vLLM registers and its Transformers knows, read from their source files: importing vLLM takes
 * seconds and starts CUDA, and this runs on every settings read. Cached until either file changes.
 */
export function environmentSupport(python: string): Known | null {
  const site = sitePackages(python);
  if (!site) return null;
  const registry = join(site, "vllm", "model_executor", "models", "registry.py");
  const auto = ["configuration_auto.py", "auto_mappings.py"].map(file => join(site, "transformers", "models", "auto", file)).filter(file => existsSync(file));
  let key: string;
  try { key = [registry, ...auto].map(file => statSync(file).mtimeMs).join(":"); } catch { return null; }
  const cached = known.get(python);
  if (cached?.key === key) return cached;
  const architectures = new Set([...readFileSync(registry, "utf8").matchAll(/^\s*"([A-Za-z][A-Za-z0-9_]*)":\s*\(/gm)].map(match => match[1]));
  const modelTypes = new Set(auto.flatMap(file => [...readFileSync(file, "utf8").matchAll(/\(\s*"([a-z0-9_-]+)",\s*"[A-Za-z0-9_]+Config"\s*\)/g)]
    .map(match => match[1])));
  let vllm: string | null = null;
  try { const info = readdirSync(site).find(name => /^vllm-.+\.dist-info$/.test(name)); vllm = info ? info.slice(5, -10) : null; } catch { /* unknown */ }
  const entry = { key, vllm, architectures, modelTypes };
  known.set(python, entry);
  return entry;
}

function checkpoint(model: VllmModel) {
  if (!isAbsolute(model.source)) return null;
  try {
    const file = join(model.source, "config.json");
    if (statSync(file).size > 4 * 1024 * 1024) return null;
    const config = JSON.parse(readFileSync(/* turbopackIgnore: true */ file, "utf8"));
    const architectures = Array.isArray(config.architectures) ? config.architectures.filter((name: unknown) => typeof name === "string") as string[] : [];
    // Checkpoint code (auto_map) runs only with remote code, which Relay never enables; vLLM decides about those.
    return architectures.length && !config.auto_map ? { architectures, modelType: typeof config.model_type === "string" ? config.model_type : "" } : null;
  } catch { return null; }
}
const supports = (environment: Known | null, model: { architectures: string[]; modelType: string }) => environment
  ? model.architectures.some(name => environment.architectures.has(name)) || environment.modelTypes.has(model.modelType) : null;

/**
 * Models whose architecture the vLLM in use does not register and its Transformers does not know, with whether the
 * other channel does. A recommendation only: Load stays available, and vLLM has the final word.
 */
export function vllmModelSupport(settings: Pick<VllmSettings, "python" | "models">): Record<string, VllmModelSupport> {
  const channels = vllmChannels(settings.python), result: Record<string, VllmModelSupport> = {};
  if (!channels) return result;
  const release = environmentSupport(channels.release), nightly = existsSync(channels.nightly) ? environmentSupport(channels.nightly) : null;
  const active = channels.active === "nightly" ? nightly : release;
  if (!active) return result;
  for (const model of settings.models) {
    const found = checkpoint(model);
    if (!found || supports(active, found)) continue;
    result[model.id] = { architecture: found.architectures[0], channel: channels.active, active: active.vllm,
      release: supports(release, found), nightly: supports(nightly, found), nightlyVllm: nightly?.vllm ?? null };
  }
  return result;
}
