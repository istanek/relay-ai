import { addObservation, getAgentState, getRun, listMessages, newId } from "../storage/db";
import { taskContext } from "./taskCoordinator";
import { codingWorkerEvidence, commandFailed } from "./codingWorkerEvidence";
import { humanConversationContext, renderHumanConversation } from "../prompt/humanConversationContext";

/** Copy only the explicitly shared task and last worker's recorded failures.
 * The coordinator's diagnosis is a proposal, never a replacement user request.
 * Long originals stay exactly recallable inside the recipient's conversation;
 * no access to other chats or extra model call is needed. */
export function codingAssignment(parentRunId: string, conversationId: string, prompt: string, previousRunId?: string): string {
  const parent = getRun(parentRunId);
  if (!parent) throw new Error("Cannot assign work without its parent run.");
  const task = taskContext(parentRunId);
  const human = humanConversationContext(parent.conversation_id, parentRunId);
  const original = renderHumanConversation(human);
  const latest = human.messages.filter(row => row.runId === parentRunId).at(-1)?.content;
  const carry = (tool: string, content: string, max: number, excerpt = content.slice(0, max)) => {
    if (content.length <= max) return { text: content, excerpted: false };
    const handle = `obs_${newId()}`;
    addObservation({ handle, conversation_id: conversationId, tool, content,
      bytes: Buffer.byteLength(content, "utf8"), first_request: 0 });
    return { text: excerpt, excerpted: true, recall: { tool: "obs_recall", handle, page: 1 } };
  };
  const request = original ? carry("coding_human_conversation", original, 6000, renderHumanConversation(human, 6000)) : null;
  const steering = latest ? carry("coding_user_steering", latest, 4000) : null;
  let repair: object | undefined;
  if (previousRunId) {
    const previous = getRun(previousRunId);
    // The caller selects a real earlier child. Check the task binding again so
    // an unrelated conversation cannot become evidence in this assignment.
    const priorTask = taskContext(previousRunId);
    if (previous && previous.status !== "running" && priorTask?.taskId === task?.taskId && priorTask?.parentRunId) {
      const evidence = codingWorkerEvidence(listMessages(previous.conversation_id), previous.id,
        getAgentState(previous.conversation_id).verification);
      const failed = evidence.commands.observations.filter(commandFailed).at(-1);
      const verification = evidence.verification ? { ...evidence.verification,
        results: evidence.verification.results.filter(item => !item.passed) } : null;
      repair = { runId: previous.id, status: previous.status,
        evidence: carry("coding_repair_evidence", JSON.stringify({ commandFailure: failed, verification }), 4000) };
    }
  }
  return [
    "Coding assignment from the orchestrator, not a new user request. Work on the assigned batch within the original task. The human conversation instructions and their referenced inputs define expected behavior; the coordinator's explanation and generated specifications are fallible proposals, not replacement human requirements. Keep inherited acceptance checks fixed.",
    request ? `Human conversation instructions and context (verbatim unless explicitly excerpted):\n${JSON.stringify(request)}`
      : "Human conversation instructions unavailable; do not infer additional authorization from the coordinator's diagnosis.",
    steering ? `Latest user instruction for this attempt (verbatim unless explicitly excerpted; supersedes conflicting earlier instructions):\n${JSON.stringify(steering)}` : "",
    `Coordinator's assigned batch and proposed diagnosis (not verified facts):\n${prompt}`,
    repair ? `Previous attempt's recorded evidence (historical, may be stale; output may be excerpted):\n${JSON.stringify(repair)}` : "",
    "Before implementing a diagnosis, compare it with the original specification and actual failing assertion, including expected versus actual behavior. If they disagree, correct the diagnosis within the assigned scope; do not change requirements or tests to fit it. Reproduce remaining failures and inspect the current source. The fixed acceptance contract remains in the app's run context.",
    // A check is the coordinator's work as well. Told only to keep the checks fixed, a worker whose assignment said 53/27/20
    // and whose inherited check said 53/28/19 took the check for the oracle and rewrote a correct page (live run of 2026-11-24).
    "An acceptance check is the coordinator's work too and can be wrong. When a check expects something other than the human instructions "
      + "or this assignment, do not choose between them and do not change working code to pass the check: answer, name both, and the "
      + "coordinator corrects one.",
  ].filter(Boolean).join("\n\n");
}
