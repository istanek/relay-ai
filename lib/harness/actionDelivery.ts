import type { TaskContract } from "./contract";
import { discoveredInputProblem, type DiscoveredInput } from "./arguments";

/** Only discovery hints, never permissions. A missing schema still permits a review of visible prose. */
export type InputHints = { readOnly: boolean; schema: DiscoveredInput };
type Source = "service" | "command";
export type ProposedDelivery = {
  channel: string;
  input: Record<string, unknown>;
  optional: string[];
  candidates: string[];
  directText?: boolean;
  problem?: string;
};

/** A cheap triage for prose in an opaque input, including a string inside a program. No API names,
 * language-specific calls or code evaluation. A match can ask for review, never refuse a call. */
const prose = (value: string) => /\p{L}[ \t]+\p{L}|\p{L}[.!?。！？](?:\s|$)|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2}/u.test(value);

function textInputs(input: unknown, optional: boolean, proposal: ProposedDelivery, depth = 0) {
  if (typeof input === "string") {
    if (!input.trim()) return;
    if (!optional && /["']/.test(input) && (/[()]/.test(input) || /https?:\/\//i.test(input))) {
      for (const match of input.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)) {
        const literal = match[1] ?? match[2];
        if (prose(literal)) proposal.candidates.push(literal);
      }
    } else if (optional || prose(input)) {
      proposal.candidates.push(input);
      proposal.directText = true;
    }
  } else if (input && typeof input === "object" && depth < 8) {
    for (const value of Object.values(input)) textInputs(value, optional, proposal, depth + 1);
  }
}

/** Use the same identity and decoded arguments for live calls and saved service receipts. */
export function serviceAction(args: Record<string, unknown>) {
  let input;
  try { input = JSON.parse(String(args.arguments)); } catch { throw new Error("MCP arguments must be valid JSON."); }
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("MCP arguments must be a JSON object.");
  return { channel: JSON.stringify([args.server, args.tool]), input: input as Record<string, unknown> };
}

export function proposedDelivery(source: Source, args: Record<string, unknown>, hints?: InputHints): ProposedDelivery | null {
  let input: Record<string, unknown>, channel = "command";
  if (source === "command") {
    const command = String(args.command);
    // Local shell work alone is not evidence of an outgoing message.
    if (!/https?:\/\//i.test(command) || !/["']/.test(command)) return null;
    input = { command };
  } else {
    ({ channel, input } = serviceAction(args));
    const problem = hints && discoveredInputProblem(input, hints.schema);
    if (problem) return { channel, input, optional: [], candidates: [], problem };
    if (hints?.readOnly) return null;
  }
  const optional = Object.keys(input).filter(key => Object.hasOwn(hints?.schema.properties ?? {}, key) && !hints?.schema.required?.includes(key));
  const proposal: ProposedDelivery = { channel, input, optional, candidates: [] };
  for (const [key, value] of Object.entries(input)) textInputs(value, optional.includes(key), proposal);
  return proposal.candidates.length || (source === "service" && hints) ? proposal : null;
}

/** Prefer text supplied directly to a service and sentence-like literals over short labels inside
 * scripts. This affects the order in which the advisory budget is spent, never tool admission. */
export function deliveryPriority(proposal: ProposedDelivery) {
  return proposal.directText || proposal.candidates.some(text => /[.!?。！？](?:\s|$)|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
    || (text.match(/\p{L}+/gu)?.length ?? 0) >= 4);
}

/** A service task may have no files and thus no artifact contract. Rebuild the same delivery scope
 * from the task's user turns after compaction and Continue. A saved quote is a pointer, never a grant. */
export function deliveryScope(requests: readonly string[], contract?: TaskContract | null) {
  const instructions = (contract?.requirements ?? []).flatMap(({ delivery }) =>
    delivery && requests.some(request => request.includes(delivery)) ? [delivery] : []);
  return { requests, instructions, defaultReportDestination: "chat" };
}

export type DeliveryDecision = "clear" | "conflict" | "uncertain";
export function deliveryDecision(raw: string, proposal: ProposedDelivery): DeliveryDecision {
  if (raw.length > 1024) return "uncertain";
  let result;
  const json = raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, "$1");
  try { result = JSON.parse(json); } catch { return "uncertain"; }
  if (!result || typeof result !== "object" || Object.keys(result).length !== 3 || typeof result.excerpt !== "string"
    || !["local", "external"].includes(result.destination)) return "uncertain";
  if (result.decision === "allow" && result.excerpt === "") return "clear";
  if (result.decision !== "extra" || result.destination !== "external") return "uncertain";
  // A claim without a corresponding piece of the proposed text cannot defer a write.
  const quote = result.excerpt.trim();
  return quote && proposal.candidates.some(value => value.includes(quote)) ? "conflict" : "uncertain";
}
