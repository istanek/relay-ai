import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { getSetting, setSetting } from "../storage/db";
import type { VllmSettings } from "./vllmTypes";

export const usesVllm = () => process.platform === "linux";
const key = "models.vllm.settings";
export function vllmSettings(): VllmSettings {
  const defaults: VllmSettings = { python: "", cudaHome: "", cCompiler: "", cxxCompiler: "", cacheDirectory: join(homedir(), ".cache", "huggingface"), port: 8000,
    contextTokens: 32768, gpuMemoryUtilization: .55, maxSequences: 1, batchTokens: 2048, disableAutotune: true, autoRestore: false, models: [] };
  const saved = getSetting(key);
  if (!saved) return defaults;
  return validateVllmSettings(JSON.parse(saved));
}
function text(value: unknown, label: string, max = 4096): string {
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`Invalid ${label}.`);
  return value.trim();
}
function integer(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be between ${min} and ${max}.`);
  return value;
}
function bool(value: unknown, label: string) { if (typeof value !== "boolean") throw new Error(`Invalid ${label}.`); return value; }
function path(value: unknown, label: string, optional = true) {
  const result = text(value, label);
  if ((!result && !optional) || (result && !isAbsolute(result))) throw new Error(`${label} must be an absolute path.`);
  return result;
}
function parser(value: unknown, label: string) {
  const result = text(value, label, 100);
  if (result && !/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error(`Invalid ${label}.`);
  return result;
}
export function validateVllmSettings(input: unknown): VllmSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Provide vLLM settings.");
  const v = input as Record<string, unknown>;
  const allowed = ["python", "cudaHome", "cCompiler", "cxxCompiler", "cacheDirectory", "port", "contextTokens", "gpuMemoryUtilization", "maxSequences", "batchTokens", "disableAutotune", "autoRestore", "models"];
  if (Object.keys(v).some(k => !allowed.includes(k))) throw new Error("Unknown vLLM setting.");
  if (typeof v.gpuMemoryUtilization !== "number" || !Number.isFinite(v.gpuMemoryUtilization) || v.gpuMemoryUtilization < .1 || v.gpuMemoryUtilization > .95) throw new Error("GPU memory fraction must be between 0.10 and 0.95.");
  if (!Array.isArray(v.models) || v.models.length > 30) throw new Error("Keep at most 30 model entries.");
  const ids = new Set<string>(), names = new Set<string>();
  const models = v.models.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(k => !["id", "name", "source", "toolParser", "reasoningParser", "textOnly"].includes(k))) throw new Error("Invalid model entry.");
    const id = text(item.id, "model ID", 80), name = text(item.name, "model name", 150), source = text(item.source, "model source");
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id) || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(name) || names.has(name)) throw new Error("Use unique model IDs and names containing letters, numbers, dots, dashes or underscores.");
    if (!isAbsolute(source) && !/^[\w-]+\/[\w.-]+$/.test(source)) throw new Error("Model source must be an absolute checkpoint directory or a Hugging Face owner/repository.");
    if (source.endsWith(".gguf")) throw new Error("Choose a complete Hugging Face checkpoint directory for vLLM, not a GGUF file.");
    ids.add(id); names.add(name);
    return { id, name, source, toolParser: parser(item.toolParser, "tool parser"), reasoningParser: parser(item.reasoningParser, "reasoning parser"), textOnly: bool(item.textOnly, "text-only setting") };
  });
  // Absent fields keep profiles saved before compiler selection compatible.
  const cCompiler = path(v.cCompiler ?? '', 'C compiler'), cxxCompiler = path(v.cxxCompiler ?? '', 'C++ compiler');
  if (Boolean(cCompiler) !== Boolean(cxxCompiler)) throw new Error('Choose both C and C++ compilers, or leave both empty for the system defaults.');
  return { python: path(v.python, "Python executable"), cudaHome: path(v.cudaHome, "CUDA directory"), cCompiler, cxxCompiler, cacheDirectory: path(v.cacheDirectory, "Model cache directory", false),
    port: integer(v.port, 1024, 65535, "Port"), contextTokens: integer(v.contextTokens, 8192, 1000000, "Context window"),
    gpuMemoryUtilization: v.gpuMemoryUtilization, maxSequences: integer(v.maxSequences, 1, 16, "Concurrent sequences"), batchTokens: integer(v.batchTokens, 256, 65536, "Batch tokens"),
    disableAutotune: bool(v.disableAutotune, "autotune setting"), autoRestore: bool(v.autoRestore, "startup setting"), models };
}
export function saveVllmSettings(input: unknown) {
  const value = validateVllmSettings(input);
  if (value.python) { if (!statSync(value.python).isFile()) throw new Error("Python executable is not a file."); accessSync(value.python, constants.X_OK); }
  for (const [label, executable] of [['C compiler', value.cCompiler], ['C++ compiler', value.cxxCompiler]]) if (executable) {
    if (!statSync(executable).isFile()) throw new Error(`${label} is not a file.`); accessSync(executable, constants.X_OK);
  }
  if (value.cudaHome && !statSync(value.cudaHome).isDirectory()) throw new Error("CUDA directory does not exist.");
  for (const model of value.models) if (isAbsolute(model.source)) {
    const config = join(model.source, "config.json");
    if (!existsSync(config) || statSync(config).size > 4 * 1024 * 1024) throw new Error(`${model.name}: choose a checkpoint directory containing config.json.`);
    JSON.parse(readFileSync(/* turbopackIgnore: true */ config, "utf8"));
  }
  setSetting(key, JSON.stringify(value)); return value;
}
export const vllmBaseUrl = () => `http://127.0.0.1:${vllmSettings().port}/v1`;
