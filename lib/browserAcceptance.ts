import type { AcceptanceCheck } from "./types";
import { servedVerificationUrl } from "../electron/browser-policy.js";
import { validateBrowserFlow } from "../electron/browser-flow.js";

export type BrowserFlowStep = { action: "click"; selector: string } | { action: "fill" | "select" | "expect_text" | "expect_value"; selector: string; value: string }
  | { action: "expect_count"; selector: string; count: number } | { action: "reload" };
export type BrowserAssertion = { assertion: "visible" | "images_loaded" | "webgl_rendered"; selector: string; minCount?: number; animated?: boolean; steps?: never }
  | { assertion: "flow"; steps: BrowserFlowStep[]; selector?: never; minCount?: never; animated?: never };
export type BrowserAssertionResult = { passed: boolean; assertion: BrowserAssertion; matched: number; detail: string; elements: Record<string, unknown>[] };
export type HtmlRuntimeResult = { passed: boolean; pagePassed?: boolean; errors: string[]; blockedRequests?: number; externalRequests?: string[]; assertions?: BrowserAssertionResult[] };
export type HtmlVerifier = (options: ({ file: string; url?: never } | { url: string; file?: never; blockedOrigins: string[] }) & { root: string; selectors?: string[]; assertions?: BrowserAssertion[] }, signal?: AbortSignal) => Promise<HtmlRuntimeResult>;

export const isBrowserUrl = (target: string) => /^https?:/i.test(target);

/** Structured, application-owned browser checks only. Never accept executable page expressions. */
export function browserAssertion(check: AcceptanceCheck): BrowserAssertion {
  if (check.kind !== "browser" || !["visible", "images_loaded", "webgl_rendered", "flow"].includes(check.assertion ?? "")) throw new Error("browser checks require assertion: visible, images_loaded, webgl_rendered or flow.");
  if (isBrowserUrl(check.target)) servedVerificationUrl(check.target);
  else if (!/\.html?$/i.test(check.target) || /^[a-z][a-z\d+.-]*:\/\//i.test(check.target)) throw new Error("browser checks require a workspace HTML file or an explicit loopback http(s) URL as target.");
  if (check.expected !== undefined) throw new Error("browser checks do not use expected text; choose the structured assertion and selector.");
  if (check.assertion === "flow") {
    if (!isBrowserUrl(check.target)) throw new Error("Browser flows require an explicit loopback http(s) URL; file previews do not establish server or storage behavior.");
    if ([check.selector, check.minCount, check.animated].some(value => value !== undefined)) throw new Error("A flow uses steps, not selector/minCount/animated fields.");
    return { assertion: "flow", steps: validateBrowserFlow(check.steps) as BrowserFlowStep[] };
  }
  if (check.steps !== undefined) throw new Error("Browser steps require assertion: flow.");
  if (typeof check.selector !== "string" || !check.selector.trim() || check.selector.length > 300) throw new Error("browser checks require a CSS selector of at most 300 characters.");
  if (check.minCount !== undefined && (!Number.isInteger(check.minCount) || check.minCount < 1 || check.minCount > 32)) throw new Error("browser minCount must be an integer from 1 to 32.");
  if (check.animated !== undefined && (typeof check.animated !== "boolean" || check.assertion !== "webgl_rendered")) throw new Error("animated is only valid for a webgl_rendered browser check.");
  return { assertion: check.assertion!, selector: check.selector, ...(check.minCount === undefined ? {} : { minCount: check.minCount }), ...(check.animated === undefined ? {} : { animated: check.animated }) };
}

export function validateBrowserChecks(checks: readonly AcceptanceCheck[]) {
  for (const check of checks) {
    if (check.kind === "browser") browserAssertion(check);
    else if ([check.assertion, check.selector, check.minCount, check.animated, check.steps].some(value => value !== undefined)) throw new Error("Browser assertion fields require kind: browser.");
  }
}

export const htmlVerifier = () => (globalThis as typeof globalThis & { __sparkChatVerifyHtml?: HtmlVerifier }).__sparkChatVerifyHtml;
