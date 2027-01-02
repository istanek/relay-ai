import { decideApproval, pendingApprovals, UNATTENDED_APPROVAL_MS } from "../tools/toolApprovals";
import type { ToolApprovalRequest } from "../types";
import type { TelegramLink } from "../storage/telegramLink";
import { safeTelegramText, telegramParts } from "./telegramApi";
import { telegramPromptRuns } from "./telegramChat";

type Prompt = { request: ToolApprovalRequest; schedule?: string; delegated: boolean };

export function telegramApprovals(link: TelegramLink): Prompt[] {
  return telegramPromptRuns(link).flatMap(run => pendingApprovals(run.conversationId)
    .filter(request => request.runId === run.id)
    .map(request => ({ request, schedule: run.schedule, delegated: run.delegated })));
}

// Keep untrusted arguments distinct from the fixed decision labels, including embedded newlines.
const quote = (value: unknown) => JSON.stringify(value);
const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "long" });

function actionDetails({ schedule, handoff, browser, args, workspace, requiredReason, risk }: ToolApprovalRequest) {
  if (schedule) return [
    ...(schedule.edit ? [
      "Current task · " + quote(schedule.edit.name) + " · " + schedule.edit.timing + " · " + when(schedule.edit.nextRun),
      "Changes · " + schedule.edit.changes.join(", ") + ". History and command permissions stay with this task.",
      schedule.edit.changes.some(change => change !== "name") ? "Changing instructions or timing resets any Google cleanup exceptions." : "",
      schedule.edit.paused ? "This task stays paused." : "",
      schedule.edit.unattended ? "This task can run commands unattended under its existing settings." : "",
    ] : []),
    "Task · " + quote(schedule.name),
    "Requested by " + quote(schedule.requestedBy.name) + " for " + quote(schedule.bot.name),
    schedule.timing + (schedule.edit ? " · Next run " : " · First run ") + when(schedule.firstRun),
    "Model · " + quote(schedule.model) + " on " + quote(schedule.endpoint),
    schedule.sameChat ? schedule.edit ? "Keeps its existing chat." : "Uses this chat and its history." : "Opens a fresh chat for each run.",
    "Instructions\n" + quote(schedule.prompt),
    schedule.commands?.length ? "Creating the task here grants none of the proposed command permissions." : "",
  ];
  if (handoff) return [quote(handoff.from.name) + " → " + quote(handoff.to.name), "Reason · " + quote(handoff.reason),
    "The receiving agent gets this task and its conversation."];
  if (browser) return [
    quote(browser.bot.name) + " · " + quote(browser.action) + " on " + quote(browser.page),
    "Element · " + quote(browser.element) + (browser.key ? " · Key " + quote(browser.key) : ""),
    browser.text !== undefined ? "Text · " + quote(browser.text) : "",
    "External site · " + quote(browser.site),
    "Request · " + quote(browser.request.method) + " " + quote(browser.request.target) + " via " + quote(browser.request.via),
    (browser.request.count ?? 1) > 1 ? "One decision covers " + browser.request.count + " requests"
      + (browser.request.differ ? " with different contents." : " with identical contents.") : "",
    "Reason · " + quote(browser.reason),
  ];
  return [requiredReason ?? "", risk ? risk.reason + " · Matched " + quote(risk.match) : "", "Workspace · " + quote(workspace),
    ...Object.entries(args).map(([name, value]) => name + " · " + quote(value))];
}

const credential = /(?:password|passwd|authorization|cookie|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=·]|\bbearer\s+\S+|BEGIN .*PRIVATE KEY/i;
const hidden = /[\u202a-\u202e\u2066-\u2069]/;

export function approvalCard({ request, schedule, delegated }: Prompt, token: string) {
  const { browser, handoff, schedule: plan } = request;
  const decline = plan?.edit ? "Keep unchanged" : plan ? "Don't schedule" : handoff ? "Keep current agent" : browser ? "Don't allow" : "Reject and stop";
  const allow = plan?.edit ? "Update task" : plan ? "Create task" : handoff ? "Transfer task" : browser ? "Allow once" : "Approve once";
  const heading = plan?.edit ? "Update this task?" : plan ? plan.timing === "Once" ? "Schedule this task?" : "Schedule this recurring task?"
    : handoff ? "Transfer this task?" : browser ? "Allow this browser request?" : "Approve this action?";
  const lines = [heading, schedule !== undefined ? "Scheduled run · " + quote(schedule) : "",
    (delegated ? "Teammate · " : "Tool · ") + request.tool, ...actionDetails(request),
    schedule !== undefined ? "Respond by " + when(request.created + UNATTENDED_APPROVAL_MS) : ""];
  const body = lines.filter(Boolean).join("\n");
  // No blind approval and no partial secret. A long action can span several messages.
  if (body.length > 30000 || hidden.test(body) || credential.test(body) || safeTelegramText(body, token) !== body) {
    const text = heading + "\n" + request.tool + "\nDetails are sensitive or too long. Review in Relay on the desktop to allow this action.";
    return { parts: [text], labels: [decline] };
  }
  const parts = telegramParts(body, token);
  return { parts: parts.map((part, i) => parts.length > 1 ? "Review " + (i + 1) + "/" + parts.length + " · " + request.tool + "\n" + part : part),
    labels: [decline, allow] };
}

export function answerApproval(link: TelegramLink, id: string, runId: string, approve: boolean) {
  const live = telegramApprovals(link).find(row => row.request.id === id && row.request.runId === runId);
  if (!live || (approve && approvalCard(live, link.token).labels.length !== 2)) return false;
  try {
    // The same server-owned request and binding checks as the desktop. No durable grants.
    decideApproval(id, runId, approve);
    return true;
  } catch { return false; } // A concurrent decision, expiry or changed binding invalidated the card.
}
