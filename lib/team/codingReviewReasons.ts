/**
 * The reasons of the coding review gate (codingReviewState in lib/team/codingOrchestration.ts): how each one opens,
 * which step of the review it reports, and the test that finds one in the reason a finished run ended with.
 *
 * The gate writes its sentences from these openings, and the notice on a finished run (runNotice in
 * lib/review/reviewPresentation.ts) recognises them by the same ones, so the two cannot come apart. The browser bundle
 * loads this module with that notice: it has no runtime imports.
 */
import type { CodingPhase } from "../harness/completion";

/** Every sentence the gate can lead a reason with. */
export const GATE_REASONS = {
  noWorker: { phase: "worker", opening: "No coding worker has run." },
  workerRunning: { phase: "blocked", opening: "The coding worker has not finished." },
  operationUnsettled: { phase: "blocked", opening: "A coding worker's local operation has not settled." },
  pathUnavailable: { phase: "blocked", opening: "A resulting artifact path is outside the workspace or unavailable." },
  noPaths: { phase: "blocked", opening: "No resulting artifact paths are recorded." },
  unreadable: { phase: "blocked", opening: "A resulting artifact is unreadable:" },
  unreadSource: { phase: "read", opening: "The main bot must read the current resulting files after the worker" },
  unviewedImages: { phase: "read", opening: "The main bot must inspect the current resulting images after the worker" },
  missingOutputs: { phase: "implementation", opening: "Required outputs are still missing:" },
  unverified: { phase: "verification", opening: "The main bot has not passed fresh" },
} as const satisfies Record<string, { phase: CodingPhase; opening: string }>;
export type GateReason = keyof typeof GATE_REASONS;

/**
 * What verify_task's refusal begins with (lib/tools/tools.ts). The reason of a run saved by an earlier build begins with
 * it too: such a run ended at the gate, whatever sentence follows.
 */
const REFUSAL_PREFIX = /^Coding review incomplete:\s*/;

/**
 * The gate reason a run ended with: the step it reports and the reason from the gate's sentence on; null for any other
 * reason. The sentence may follow one clause that ends in ": ", as the completion decision writes it
 * (lib/harness/completion.ts: "The worker's result has not been reviewed yet: ..."). `phase` is null for a reason that
 * has the refusal's prefix and a sentence the gate no longer writes.
 */
export function codingGateReason(text: string): { phase: CodingPhase | null; detail: string } | null {
  const body = text.replace(REFUSAL_PREFIX, "");
  const clause = /^[^.:]*: /.exec(body)?.[0].length ?? 0;
  for (const detail of clause ? [body, body.slice(clause)] : [body]) {
    const found = Object.values(GATE_REASONS).find(reason => detail.startsWith(reason.opening));
    if (found) return { phase: found.phase, detail };
  }
  return body === text ? null : { phase: null, detail: body };
}
