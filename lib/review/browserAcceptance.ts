import type { AcceptanceCheck, BrowserCheckStep } from "../types";
import { normalizeBrowserAssertion } from "../../electron/browser-acceptance-contract.js";

export type BrowserAssertion = { assertion: NonNullable<AcceptanceCheck["assertion"]>; selector: string; expected?: string; minCount?: number; animated?: boolean };
/** heldBeforeSteps: it passed, and was already true before every step of the check that uses the page's controls, the first included (electron/browser-acceptance-contract.js, comparableBeforeSteps). */
export type BrowserAssertionResult = { passed: boolean; assertion: BrowserAssertion; matched: number; detail: string; elements: Record<string, unknown>[]; heldBeforeSteps?: true };

/**
 * Said on a passing check that proves little about its steps. It stays a pass. It does not prove a behavior requirement
 * (requirementStatus in lib/harness/contract.ts); for any other requirement whether it is strong enough is the task
 * owner's call, and this is the fact they decide it by.
 */
export const HELD_BEFORE_STEPS = "it was already true before the steps ran, so a page whose controls do nothing would pass too. "
  + "The task owner can replace the check with revise_checks so that it asserts what only the steps make true";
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
