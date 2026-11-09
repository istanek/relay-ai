import type { Schema, ToolDefinition } from "./toolTypes";
import type { AcceptanceCheck, TaskContract } from "./types";

/** Model-facing requirements own their checks. Numeric joins remain an internal,
 * backwards-compatible storage format, never a bookkeeping task for the model. */
export function contractInputDefinition(legacy: ToolDefinition, allowCommands = true): ToolDefinition {
  const properties = legacy.function.parameters.properties!;
  const checks = structuredClone(properties.checks);
  checks.description = "No test yet: behavior with checks:[], projectChecks:[] stays unverified. source_read proves exposure only.";
  if (!allowCommands) checks.items!.properties!.kind.enum = checks.items!.properties!.kind.enum!.filter(kind => kind !== "command");
  const requirement: Schema = { type: "object", properties: {
    requirement: { type: "string", minLength: 1, maxLength: 300 },
    kind: { type: "string", enum: ["artifact", "behavior", "source"], description: "artifact: files/build; behavior: runtime, never presence/build; source: cited URLs." },
    checks,
    projectChecks: { type: "array", maxItems: 64, items: { type: "string", minLength: 1, maxLength: 300 }, description: "Exact validation/verify_task names. Node runtime tests: scripts.test; after handoff owner links via extend_verification, then verify_task." },
  }, required: ["requirement", "kind", "checks"] };
  return { ...legacy, function: { ...legacy.function,
    description: "Owner checks. finalReviews: requested [{botId,paths}], else []. Browser: setup then assertion; text_equals needs selector/expected.",
    parameters: { type: "object", properties: {
      operation: { type: "string", enum: ["define", "extend_verification", "correct_check"], description: "Correct one failed browser check: keep requirement/description; change expected/selector or one setup. Needs reason, finalReviews:[], independent review." },
      correctionReason: { type: "string", minLength: 20, maxLength: 1500 },
      objective: { ...properties.objective, description: "Goal; repeat unchanged for extensions." }, scope: properties.scope, constraints: properties.constraints,
      decisions: properties.decisions, risks: properties.risks, finalReviews: properties.finalReviews,
      requirements: { type: "array", maxItems: 64, items: requirement },
    }, required: ["objective", "requirements", "finalReviews"] },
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
  if (extending && rest.objective !== undefined) {
    if (rest.objective !== previous!.objective) throw new Error("Verification extension must preserve the saved objective.");
    delete rest.objective;
  }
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
