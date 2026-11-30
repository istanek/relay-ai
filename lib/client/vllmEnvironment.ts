import type { VllmSettings } from "../models/vllmTypes";

// Settings > Local models > Advanced folds the launch settings a working installation sets once (where vLLM, CUDA
// and the compilers are, where models are cached, how the server listens and batches) into one block. This is what
// that block says while closed and when it needs the user.

const fileName = (path: string) => path.split("/").filter(Boolean).at(-1) || path;

/** One line for the folded block: what is set, so nobody has to open it to check. */
export function vllmEnvironmentSummary(settings: VllmSettings) {
  return [
    settings.python ? `Python ${settings.python}` : "Python executable not set",
    settings.cudaHome ? `CUDA ${settings.cudaHome}` : "",
    settings.cCompiler && settings.cxxCompiler ? `${fileName(settings.cCompiler)} and ${fileName(settings.cxxCompiler)}` : "",
    `port ${settings.port}`,
  ].filter(Boolean).join(" · ");
}

// What saving and loading say when one of these settings is missing or wrong (vllmSettings.ts, vllmRuntime.ts).
const environmentMessages = [/Python executable/, /CUDA directory/, /C(?:\+\+)? compilers?\b/, /CUDA rejected the host compiler/, /Model cache directory/,
  /Port \d+ is already in use/, /Port must be/, /Batch tokens/, /vLLM runtime could not start/, /\bENOENT\b/, /\bEACCES\b/];

/**
 * What in the folded block needs the user: no Python executable yet, or a save or load message about one of its
 * settings. Empty when nothing does. The page opens the block when this changes to a new problem.
 */
export function vllmEnvironmentProblem(settings: VllmSettings, messages: (string | null | undefined)[] = []) {
  if (!settings.python) return "Python executable not set";
  return messages.find(message => message && environmentMessages.some(pattern => pattern.test(message)))?.slice(0, 300) || "";
}
