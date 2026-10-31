/** Read-only process identity without importing the model loader or tool catalog.
 * A foreign server on the configured port is not this app's owned process. */
export function ownServerGeneration(): number | undefined {
  const current = (globalThis as typeof globalThis & { sparkChatLlama?: { pid: number | null; generation?: number } }).sparkChatLlama;
  if (!current?.pid) return undefined;
  try { process.kill(current.pid, 0); return current.generation ?? 0; } catch { return undefined; }
}
