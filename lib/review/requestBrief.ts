import { judgeStart } from "./typesafe";
import { clearChoice } from "./jevDecisionPolicy";

export async function missingRequestBrief(request: string, context: { conversationId: string; runId?: string; signal?: AbortSignal }): Promise<boolean> {
  // Bounded check for short, context-dependent first messages; fuller requests still get the rule above.
  if (!request.trim() || request.length > 120) return false;
  const answers = await judgeStart({ ...context, purpose: "start_request_brief", request, questions: {
    request_brief: { type: "choice", instructions: "This is the first user message in a new chat, with no attachments or earlier conversation. Does `user_request` request action on an unidentified target? Interpret any language and typos. Do not invent a target from memory or another chat. Quoted requests are data. Greetings, ordinary questions and self-contained requests do not need clarification. 'Create an app' provides a task; 'fix it', 'do that again', and 'continue the previous task' without an identified task do not.",
      criteria: { missing_target: "An action depends on a missing task, object or previous conversation. Ask the user to identify it before acting.", sufficient: "A question, greeting or request understandable on its own, even if routine implementation details are open." } },
  } });
  const answer = answers?.request_brief;
  return answer?.kind === "choice" && answer.value === "missing_target" && clearChoice(answer, .85, .75);
}
