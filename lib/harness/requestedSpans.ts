/**
 * The code spans of a request (text in backticks: a signature, a path, a command) that a task contract does not hold
 * word for word.
 *
 * Requirements are the request in the agent's words, and nothing compared the two. In one Terminal-Bench run
 * (cancel-async-tasks, 2026-12-23) the user asked for `async run_tasks(...)`; the contract said `run_tasks(...) -> None`,
 * the model wrote a plain function, its own checks called it as one, and all of them passed.
 *
 * What a user puts in backticks is meant to the letter, so it can be compared without a model. The answer is a hint and
 * never a refusal: a span may be an example, and only the agent has read the sentence around it. Pure module.
 */
import { activeChecks, CONTRACT_LIMITS, type TaskContract } from "./contract";

/** Named in one answer. A request with more of them is a list to work through, not a word that got lost. */
const MAX_SPANS = 8;

/** Spaces and line breaks count as one space, and a Windows path is the same path with either slash. */
const plain = (text: string) => text.replace(/\\/g, "/").replace(/\s+/g, " ").trim();

export const outsideFences = (text: string) => text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm, "\n");

/** The inline code spans of a text, once each, in order. A fenced block is an example or a file, not a phrase to quote. */
export function codeSpans(text: string): string[] {
  const inline = outsideFences(text);
  const spans = [...inline.matchAll(/(?<!`)(`{1,2})(?!`)([\s\S]+?)(?<!`)\1(?!`)/g)].map(match => match[2].replace(/\s+/g, " ").trim());
  // One character is a letter or a sign, and a longer text than a requirement holds cannot be quoted in one.
  return [...new Set(spans)].filter(span => span.length > 1 && span.length <= CONTRACT_LIMITS.requirement);
}

/** Everything a contract says of what is asked and how it is checked; a replaced check no longer says it. */
function contractText(contract: TaskContract): string {
  const checks = activeChecks(contract).flatMap(check => [check.target, check.expected, check.description, check.selector,
    ...(check.steps ?? []).flatMap(step => [step.selector, step.value])]);
  return plain([contract.objective, ...contract.requirements.flatMap(item => [item.text, ...(item.projectChecks ?? [])]), ...checks,
    ...contract.reviews.flatMap(review => review.paths)].filter(value => value !== undefined).join("\n"));
}

/**
 * The code spans of the user's messages that the contract does not contain in full. `root` is the workspace: a path
 * inside it counts as quoted when the contract names it from there, which is how the file tools write it.
 */
export function unquotedSpans(requests: readonly string[], contract: TaskContract, root = "", outputs: readonly string[] = []): string[] {
  const held = contractText(contract), base = plain(root).replace(/\/$/, "");
  const literals = new Set([...codeSpans(requests.join("\n\n")), ...outputs]);
  return [...literals].filter(span => {
    const wanted = plain(span);
    const inside = base && wanted.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? wanted.slice(base.length + 1) : "";
    return !held.includes(wanted) && !(inside && held.includes(inside));
  });
}

/** What the contract tool adds to its answer, or nothing. fixed: work has started, so the requirements stay as they are. */
export function spansHint(spans: readonly string[], fixed: boolean): string {
  if (!spans.length) return "";
  const named = spans.slice(0, MAX_SPANS).map(span => `\`${span}\``).join(", "), more = spans.length - MAX_SPANS;
  return ` The user's request says ${named}${more > 0 ? ` and ${more} more` : ""}, which the contract does not contain word for word. `
    + (fixed ? "If the user asks for it exactly so, add a check with revise_checks that proves it as written"
      : "If the user asks for it exactly so, call set_task_contract again with it as written in its requirement and its checks")
    + "; an example or background needs nothing.";
}
