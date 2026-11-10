import type { AcceptanceCheck, BrowserCheckStep } from "./types";
import { normalizeBrowserAssertion } from "../electron/browser-acceptance-contract.js";

export type BrowserAssertion = { assertion: NonNullable<AcceptanceCheck["assertion"]>; selector: string; expected?: string; minCount?: number; animated?: boolean };
export type BrowserAssertionResult = { passed: boolean; assertion: BrowserAssertion; matched: number; detail: string; elements: Record<string, unknown>[] };
/** pageErrors: console errors, failed and blocked loads, reported once per page rather than on every assertion. */
export type HtmlRuntimeResult = { passed: boolean; pagePassed?: boolean; pageErrors?: string[]; errors: string[]; blockedRequests?: number; externalRequests?: string[];
  assertions?: BrowserAssertionResult[]; completedSteps?: number;
  cancelled?: true; terminationProof?: { kind: "isolated-browser"; viewDestroyed: true; connectionsClosed: true; storageCleared: true } };
export type HtmlVerifier = (options: { file: string; root: string; selectors?: string[]; assertions?: BrowserAssertion[]; steps?: BrowserCheckStep[] }, signal?: AbortSignal) => Promise<HtmlRuntimeResult>;

/** The assertion part of a browser check, in the verifier's shape. Checks are validated when they are saved (lib/harness/checks.ts). */
export function browserAssertion(check: AcceptanceCheck): BrowserAssertion {
  if (check.kind !== "browser") throw new Error("Browser assertions require kind: browser.");
  return normalizeBrowserAssertion(check) as BrowserAssertion;
}

/** The native verifier is installed by the Electron main process (electron/html-verifier.js). */
export const htmlVerifier = () => (globalThis as typeof globalThis & { __sparkChatVerifyHtml?: HtmlVerifier }).__sparkChatVerifyHtml;
