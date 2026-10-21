import type { ScreenAction } from "./sharedScreen";

export type ChromeTabBridge = {
  begin(options?: { automatic?: boolean; browserOnly?: boolean }): Promise<{ code: string; expiresAt: number; remembered?: boolean }>;
  hasRemembered?(): boolean;
  /** The bundled and the running Relay Tab version as of the latest session (electron/chrome-tab-bridge.js). */
  extension?(): { expected: string; running: string; outdated: boolean } | null;
  status(): { state: "idle" | "pairing" | "paired" | "connected"; source?: { id: string; name: string } };
  currentTab?(signal?: AbortSignal): Promise<boolean>;
  active(): boolean; target(): { id: string; name: string } | null;
  reset(): void; capture(signal?: AbortSignal): Promise<{ data: string; target: { sourceId: string; binding: string } }>;
  inspect(sourceId: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  execute(target: Record<string, unknown>, action: ScreenAction, signal: AbortSignal): Promise<unknown>;
};
type Scope = { pairingId: string; conversationId: string; botId: string };
type State = { scope?: Scope; queue: Promise<unknown>; canceled: Set<string> };
const host = globalThis as typeof globalThis & { __sparkChromeTabs?: ChromeTabBridge; __sparkChromePairState?: State; __sparkChromeExtensionArchive?: () => Uint8Array };
const state = () => host.__sparkChromePairState ??= { queue: Promise.resolve(), canceled: new Set() };
export const chromeTabBridge = () => host.__sparkChromeTabs;
export const chromeExtensionArchive = () => host.__sparkChromeExtensionArchive?.();
function key(scope: Scope) { return `${scope.conversationId}/${scope.botId}/${scope.pairingId}`; }
function matches(a: Scope | undefined, b: Scope) { return !!a && key(a) === key(b); }
export function chromeScope(pairingId: unknown, conversationId: string, botId: string): Scope {
  if (typeof pairingId !== "string" || !/^[a-f0-9-]{36}$/i.test(pairingId)) throw new Error("Start Chrome tab pairing again.");
  return { pairingId, conversationId, botId };
}
export async function beginChromePair(scope: Scope, beforeBegin: () => void, automatic = false, browserOnly = false) {
  const bridge = chromeTabBridge(); if (!bridge) throw new Error("Chrome tab sharing requires the updated desktop application.");
  const current = state();
  const operation = current.queue.catch(() => {}).then(async () => {
    if (current.canceled.has(key(scope))) throw new Error("Chrome pairing was canceled.");
    beforeBegin(); current.scope = scope;
    const result = await bridge.begin({ automatic, ...(browserOnly ? { browserOnly: true } : {}) });
    if (!matches(current.scope, scope) || current.canceled.has(key(scope))) {
      bridge.reset(); throw new Error("Chrome pairing was canceled.");
    }
    return { ...result, pairingId: scope.pairingId };
  });
  current.queue = operation.catch(() => {});
  return operation;
}
export function cancelChromePair(scope: Scope) {
  const current = state(); current.canceled.add(key(scope));
  while (current.canceled.size > 256) current.canceled.delete(current.canceled.values().next().value!);
  if (matches(current.scope, scope)) { current.scope = undefined; chromeTabBridge()?.reset(); }
}
export function chromePairStatus(scope: Scope) {
  if (!matches(state().scope, scope) || state().canceled.has(key(scope))) return { state: "idle" as const };
  return chromeTabBridge()?.status() ?? { state: "idle" as const };
}
export function assertChromePair(scope: Scope) {
  if (chromePairStatus(scope).state !== "connected") throw new Error("Connect the selected Chrome tab again before sharing.");
}
