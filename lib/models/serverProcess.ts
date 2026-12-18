import { setTimeout as delay } from "node:timers/promises";

/**
 * A model server's process, as the app that started it sees it: whether it still exists, and ending it so that its
 * end is known. The app runs two such servers, the chat model's (lib/models/localModels.ts) and the decision model's
 * (lib/review/jevLocalServer.ts), and each loads a model into the GPU's memory. A server that was told to end and
 * was then taken for gone would leave that memory held while the next one is started beside it. The chat model's
 * server stops through this module; the decision model's asks it whether its process lives.
 *
 * This module imports nothing of the app.
 */

/** Whether the process `pid` exists. No process id, and one this process cannot ask about, count as gone. */
export function isAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tells the process `pid` to end and waits until it is gone, for LLAMA_STOP_TIMEOUT_MS at most: ten seconds unless
 * set, and between 10 milliseconds and 30 seconds. True once it has ended. False when it is still alive after the
 * wait: the caller keeps the process id and says that the server has not stopped.
 */
export async function endProcess(pid: number): Promise<boolean> {
  try { process.kill(pid); } catch { /* Verify exit below, including kill failures. */ }
  const timeout = Math.max(10, Math.min(30000, Number(process.env.LLAMA_STOP_TIMEOUT_MS) || 10000));
  const deadline = Date.now() + timeout;
  while (isAlive(pid) && Date.now() < deadline) await delay(50);
  return !isAlive(pid);
}
