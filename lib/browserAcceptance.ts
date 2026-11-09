import type { AcceptanceCheck, BrowserCheckStep } from "./types";
import { normalizeBrowserAssertion, normalizeBrowserSteps } from "../electron/browser-acceptance-contract.js";

export type BrowserAssertion = { assertion: NonNullable<AcceptanceCheck["assertion"]>; selector: string; expected?: string; minCount?: number; animated?: boolean };
export type BrowserAssertionResult = { passed: boolean; assertion: BrowserAssertion; matched: number; detail: string; elements: Record<string, unknown>[] };
export type HtmlRuntimeResult = { passed: boolean; pagePassed?: boolean; errors: string[]; blockedRequests?: number; externalRequests?: string[]; assertions?: BrowserAssertionResult[]; completedSteps?: number;
  cancelled?: true; terminationProof?: { kind: "isolated-browser"; viewDestroyed: true; connectionsClosed: true; storageCleared: true } };
export type HtmlVerifier = (options: { file: string; root: string; selectors?: string[]; assertions?: BrowserAssertion[]; steps?: BrowserCheckStep[] }, signal?: AbortSignal) => Promise<HtmlRuntimeResult>;

/** Structured, application-owned browser checks only. Never accept executable page expressions. */
export function browserAssertion(check: AcceptanceCheck): BrowserAssertion {
  if (check.kind !== "browser") throw new Error("Browser assertions require kind: browser.");
  if (!/\.html?$/i.test(check.target)) throw new Error('browser checks require a workspace .html or .htm file as target; localhost/dev-server URLs are not supported by this verifier. Keep runtime requirements as kind: "behavior". If no suitable test exists yet, use checks: [] and projectChecks: []; the requirement remains unverified. Have the coding worker add a real runtime test that exits; for Node apps, expose it through package.json scripts.test. If a local server is needed, the test must start and stop it itself before exiting; do not rely on a worker\'s background server surviving handoff. After handoff, the owner links the exact available project check name using extend_verification, then runs verify_task. Project tests must finish within 45 seconds; automatic checks share 120 seconds, and dependencies must already be installed. File presence, build/typecheck or placeholders do not prove behavior; unavailable services/credentials remain blockers.');
  normalizeBrowserSteps(check.steps);
  return normalizeBrowserAssertion(check) as BrowserAssertion;
}

export function validateBrowserChecks(checks: readonly AcceptanceCheck[]) {
  const errors: string[] = [];
  for (const [index, check] of checks.entries()) {
    try {
      if (check.kind === "browser") browserAssertion(check);
      else if ([check.assertion, check.selector, check.minCount, check.animated, check.steps].some(value => value !== undefined)) throw new Error("Browser assertion fields require kind: browser.");
    } catch (error) {
      errors.push(`Check ${index} (${check.description}, ${check.target}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
}

export const htmlVerifier = () => (globalThis as typeof globalThis & { __sparkChatVerifyHtml?: HtmlVerifier }).__sparkChatVerifyHtml;
