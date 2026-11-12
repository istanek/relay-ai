/** Runtime resource ownership is separate from task state and write admission.
 * Stop signals owners immediately; callers may await bounded termination proof
 * before transferring write authority. A timeout never counts as settlement. */
type Resource = { id: string; kind: string; cancel: (reason: unknown) => void; settled: Promise<boolean> };
type Owner = { resources: Map<string, Resource>; signal?: AbortSignal; stopped?: unknown; quiescing?: unknown };
const shared = globalThis as typeof globalThis & { relayRunResources?: Map<string, Owner> };
const owners = () => shared.relayRunResources ??= new Map();
const owner = (runId: string) => {
  let entry = owners().get(runId);
  if (!entry) { entry = { resources: new Map() }; owners().set(runId, entry); }
  return entry;
};
function cancel(entry: Owner, reason: unknown) {
  entry.stopped = reason;
  for (const resource of entry.resources.values()) try { resource.cancel(reason); } catch { /* Settlement remains pending. */ }
}
export function bindRunResources(runId: string, signal: AbortSignal): () => void {
  const entry = owner(runId);
  entry.signal = signal;
  const stop = () => cancel(entry, signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return () => {
    signal.removeEventListener("abort", stop);
    if (!entry.resources.size) owners().delete(runId);
  };
}
export function registerRunResource(runId: string, resource: Resource): void {
  const entry = owner(runId);
  if (entry.resources.has(resource.id)) throw new Error("The runtime resource is already registered.");
  entry.resources.set(resource.id, resource);
  void resource.settled.then(confirmed => {
    if (confirmed && entry.resources.get(resource.id) === resource) entry.resources.delete(resource.id);
  }, () => { /* No confirmation: ownership remains. */ });
  if (entry.signal?.aborted || entry.stopped !== undefined || entry.quiescing !== undefined) resource.cancel(entry.signal?.reason ?? entry.stopped ?? entry.quiescing);
}

/** Quiescing for a handoff does not cancel the task: newly admitted resources
 * remain usable after the confirmed release. Stop is inherited from the signal. */
export async function quiesceRunResources(runId: string, reason: unknown = new DOMException("Stopping owned resources before handing off work.", "AbortError"), timeoutMs = 20_000): Promise<{ settled: boolean; pending: string[] }> {
  const entry = owners().get(runId);
  if (!entry) return { settled: true, pending: [] };
  entry.quiescing = reason;
  const resources = [...entry.resources.values()];
  for (const resource of resources) try { resource.cancel(reason); } catch { /* Await proof below. */ }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled(resources.map(resource => resource.settled)),
    new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  clearTimeout(timer);
  const pending = [...entry.resources.values()].map(resource => `${resource.kind}:${resource.id}`);
  delete entry.quiescing;
  return { settled: !pending.length, pending };
}
