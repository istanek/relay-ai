import { AsyncLocalStorage } from "node:async_hooks";

const MAX_X_PASSES = 4;
type Budget = { passes: number; failures: number };
const research = new AsyncLocalStorage<Budget>();

/** A parent's consultations share its research allowance; nesting cannot reset it. */
export function withResearchBudget<T>(work: () => T): T {
  return research.getStore() ? work() : research.run({ passes: 0, failures: 0 }, work);
}

export function researchBudgetInstruction(): string {
  const budget = research.getStore();
  if (!budget) return "";
  const remaining = Math.max(0, MAX_X_PASSES - budget.passes);
  return `X research allowance: ${remaining} of ${MAX_X_PASSES} passes remain for this run, shared with delegated consultants. Each pass can search multiple related topics. Stop earlier when you have useful sources. Two consecutive failed passes close X research for this run. When no passes remain, finish the requested answer or artifact from available evidence, explicitly identifying gaps. Do not restart the same research through another bot, MCP or shell to evade this allowance.`;
}

export async function withXResearchPass<T>(work: () => Promise<T>): Promise<T> {
  const budget = research.getStore();
  if (!budget) return work();
  if (budget.passes >= MAX_X_PASSES || budget.failures >= 2) {
    throw new Error(`${budget.failures >= 2 ? "Two consecutive X research passes failed" : `The ${MAX_X_PASSES}-pass X research allowance is exhausted`}. No further X request was sent. Finish with the sources already retrieved and clearly state any missing evidence; do not delegate or retry more X searches in this run.`);
  }
  // Reserve before awaiting: parallel consultants cannot exceed the shared cap.
  budget.passes++;
  try { const result = await work(); budget.failures = 0; return result; }
  catch (error) { budget.failures++; throw error; }
}
