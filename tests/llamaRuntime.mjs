import { usesVllm } from "../lib/models/vllmSettings.ts";

/**
 * For tests of the llama.cpp server this app starts on Windows and macOS. On Linux the managed runtime is vLLM
 * (usesVllm in lib/models/vllmSettings.ts): localServerState, stopLocalServer and restoreLocalModel return into
 * lib/models/vllmRuntime.ts and /api/local-models answers for vLLM. A test that loads, stops or lists through the
 * llama.cpp path gets vLLM's answer there, or waits for a process that is never started, which hung the whole run.
 * Such a test takes this option and is skipped on Linux. The owner chose skipping over running these tests against
 * the llama.cpp code through a runtime override (30 Nov 2026).
 */
export const llamaOnly = { skip: usesVllm() && "llama.cpp runtime: on Linux the app manages vLLM instead" };
