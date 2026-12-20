/**
 * The decision model the app runs itself, as the modules that ask Jev see it: whether there is one, and its address
 * once its server answers. The server is lib/review/jevLocalServer.ts, which registers itself here when it loads.
 *
 * This module imports nothing. The modules that ask Jev (lib/review/typesafe.ts, lib/review/jevRunContext.ts) are in
 * the application's large import cycle, and the server needs the local model list, which is in it too: a direct
 * import would add the server to that cycle. Until the server module has loaded there is no managed model, which is
 * also the right answer where it never loads.
 */
type ManagedJev = {
  /** A decision model is installed that the app can run. */
  available: () => boolean;
  /** The server's address (http://127.0.0.1:<port>/v1), started if need be and waited for up to `waitMs`; "" when it is not ready by then. */
  address: (waitMs: number, signal?: AbortSignal) => Promise<string>;
  /** The largest question the running server takes, in tokens: the context it was started with. null when none runs. */
  context?: () => number | null;
  /** Why the last start failed, in the words the model's row shows; null when none failed. */
  why?: () => string | null;
};
const shared = globalThis as typeof globalThis & { sparkManagedJev?: ManagedJev };

export function registerManagedJev(managed: ManagedJev) { shared.sparkManagedJev = managed; }

export function managedJevAvailable(): boolean {
  try { return shared.sparkManagedJev?.available() ?? false; } catch { return false; }
}

/** The context of the server that runs, or null: when none runs, or it is not known. */
export function managedJevContext(): number | null {
  try { return shared.sparkManagedJev?.context?.() ?? null; } catch { return null; }
}

/** Why the app's own decision model is not running, when its last start failed and said why; null otherwise. */
export function managedJevWhy(): string | null {
  try { return shared.sparkManagedJev?.why?.() ?? null; } catch { return null; }
}

/** Never throws: a server that cannot be started is one that does not answer, and the caller decides what follows. */
export async function managedJevAddress(waitMs: number, signal?: AbortSignal): Promise<string> {
  try { return await shared.sparkManagedJev?.address(waitMs, signal) ?? ""; } catch { return ""; }
}
