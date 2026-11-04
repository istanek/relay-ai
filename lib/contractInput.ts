import type { Schema, ToolDefinition } from "./toolTypes";
import type { AcceptanceCheck, TaskContract } from "./types";

/** Model-facing requirements own their checks. Numeric joins remain an internal,
 * backwards-compatible storage format, never a bookkeeping task for the model. */
export function contractInputDefinition(legacy: ToolDefinition, allowCommands = true): ToolDefinition {
  const properties = legacy.function.parameters.properties!;
  const checks = structuredClone(properties.checks);
  if (!allowCommands) checks.items!.properties!.kind.enum = checks.items!.properties!.kind.enum!.filter(kind => kind !== "command");
  const requirement: Schema = { type: "object", properties: {
    requirement: { type: "string", minLength: 1, maxLength: 300 },
    kind: { type: "string", enum: ["artifact", "behavior", "source"] },
    checks,
    projectChecks: { type: "array", maxItems: 64, items: { type: "string", minLength: 1, maxLength: 300 }, description: "Exact pinned project names; not syntax checks." },
  }, required: ["requirement", "kind", "checks"] };
  return { ...legacy, function: { ...legacy.function,
    description: "Owner goals/checks. Define: finalReviews lists requested reviewers and final files ([] if none). Extend: only additions. correct_check: finalReviews MUST be [] to preserve saved reviewers. Browser scenarios start fresh; behavior checks need assertion plus steps (e.g. assertion: text_equals, selector, expected after clicks).",
    parameters: { type: "object", properties: {
      operation: { type: "string", enum: ["define", "extend_verification", "correct_check"], description: "Define needs objective. Extend adds evidence. Correct one owner-verified failed browser check: keep saved requirement/description; change exact expected/selector OR one setup selector OR append setup. Include correctionReason and finalReviews: []; saved independent review required." },
      correctionReason: { type: "string", minLength: 20, maxLength: 1500 },
      objective: properties.objective, scope: properties.scope, constraints: properties.constraints,
      decisions: properties.decisions, risks: properties.risks, finalReviews: properties.finalReviews,
      requirements: { type: "array", maxItems: 64, items: requirement, description: "Define: all requirements. Extend: additions. Empty checks stay unverified." },
    }, required: ["requirements", "finalReviews"] },
  } };
}

/** Called only after validating the advertised schema. No rejected checks are
 * dropped, guessed or credited as evidence. Legacy calls still use their schema. */
export function normalizeContractInput(args: Record<string, unknown>, previous?: TaskContract | null): Record<string, unknown> {
  const { requirements, ...rest } = args;
  const rows = requirements as { requirement: string; kind: "artifact" | "behavior" | "source"; checks: AcceptanceCheck[]; projectChecks?: string[] }[];
  const extending = args.operation === "extend_verification" || args.operation === "correct_check";
  if (!rows.length && !(extending && (args.finalReviews as unknown[] | undefined)?.length)) throw new Error("Provide at least one requirement with its checks, or finalReviews to add during extend_verification.");
  if (extending && !previous) throw new Error("Define the task before extending its verification.");
  const names = rows.map(row => row.requirement);
  if (new Set(names).size !== names.length) throw new Error("Each requirement must appear once; put all its checks in that entry.");
  const checks: AcceptanceCheck[] = [];
  const coverage = rows.map(row => {
    const acceptanceIndex = extending ? previous!.acceptance.indexOf(row.requirement) : names.indexOf(row.requirement);
    if (acceptanceIndex < 0) throw new Error(`Unknown saved requirement ${JSON.stringify(row.requirement)}. Use exact text from: ${JSON.stringify(previous!.acceptance)}.`);
    const checkIndexes = row.checks.map(check => { checks.push(check); return checks.length - 1; });
    return { acceptanceIndex, kind: row.kind, checkIndexes, ...(row.projectChecks ? { projectChecks: row.projectChecks } : {}) };
  });
  if (checks.length > 64) throw new Error(`At most 64 checks across all requirements; received ${checks.length}.`);
  return { ...(extending ? rest : { scope: [], constraints: [], decisions: [], risks: [], ...rest, acceptance: names }), checks, coverageVersion: 1, coverage };
}
