import { setTimeout as sleep } from "node:timers/promises";
import { codingActivities } from "../team/codingActivity";
import type { CodingActivityParticipant, RunParticipant } from "../types";
import type { TelegramLink } from "../storage/telegramLink";
import { loadingNotice } from "./telegramLocalModels";
import { sendTeamUpdate } from "./telegramApi";

const roles = { owner: "Koordinace a kontrola", teammate: "Teammate", coding: "Programování", advisor: "Hybrid advisor", reviewer: "Hybrid source check" };
const short = (value: string) => Array.from(value.replace(/\s+/g, " ").trim()).slice(0, 72).join("");

function description({ role, name, model, connection }: RunParticipant) {
  const actor = role === "advisor" || role === "reviewer" ? "" : " · " + short(name);
  return roles[role] + actor + "\n" + short(model) + " · " + short(connection);
}

function phase(row: CodingActivityParticipant) {
  if (row.label === "Not started") return "Nespuštěno";
  if (row.label === "Approval needed" || row.label === "Waiting for approval") return "Čeká na schválení";
  if (row.label === "Assigning work") return "Zadává práci";
  if (row.label === "Failed") return "Chyba";
  return {
    planning: "Plánuje", working: "Pracuje", coding: "Programuje", waiting: row.runId ? "Čeká na výsledek" : "Čeká na zadání",
    reviewing: "Kontroluje výsledek", returned: "Práce předána", completed: "Hotovo", attention: "Vyžaduje pozornost",
    stopping: "Zastavuje se", stopped: "Zastaveno",
  }[row.phase];
}

// Reuse the original choice card, or send one silent update. Never put task text or tool arguments on it.
export function telegramTeam({ token, chatId }: TelegramLink, signal: AbortSignal,
  mode: "coding" | "specialist" | "single", messageId?: number) {
  const team = new Map<string, number>();
  let version = 0, publishing = false, started = false, loading = false;
  let owner = "", worker = "", ownerStatus = "", workerStatus = "", pendingWorker = "", last = "";
  const summary = () => {
    const lines = [...team].map(([label, count]) => count > 1 ? label + " ×" + count : label);
    const lead = owner && (ownerStatus ? owner + "\n" + ownerStatus : owner);
    const implementation = worker || pendingWorker;
    const coder = implementation && (workerStatus ? implementation + "\n" + workerStatus : implementation);
    return [lead, coder, ...lines].filter(Boolean).join("\n\n");
  };
  async function publish() {
    publishing = started = true;
    try {
      while (!signal.aborted) {
        if (last && messageId) await sleep(1100, undefined, { signal, ref: false });
        const current = version;
        const text = summary();
        if (!text || text === last) return;
        const id = await sendTeamUpdate(token, chatId, text, signal, messageId);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        messageId = id;
        last = text;
        if (version === current) return;
      }
    } finally { publishing = false; }
  }
  function changed() {
    version++;
    if (!publishing && (!started || messageId)) void publish().catch(() => { /* Progress never holds up a reply. */ });
  }
  function observe(participant: RunParticipant | { role: "loading" }) {
    if (signal.aborted) return;
    if (participant.role === "loading") {
      if (!loading) void sendTeamUpdate(token, chatId, loadingNotice, signal).catch(() => {});
      loading = true;
      return;
    }
    if (participant.role === "owner") {
      if (mode === "single" && !messageId) return;
      owner = mode === "coding" ? description(participant) :
        (mode === "specialist" ? "Specialista · " : "Pouze ") + short(participant.name);
    } else if (participant.role === "coding") {
      worker = description(participant);
      workerStatus = "Programuje";
    } else {
      let label = description(participant);
      if (!team.has(label) && team.size >= 12) label = "Additional assignments";
      team.set(label, (team.get(label) ?? 0) + 1);
    }
    changed();
  }
  function refresh(runId?: string) {
    if (!runId || mode !== "coding" || signal.aborted) return;
    try {
      const activity = codingActivities([runId]).get(runId);
      if (!activity) return;
      const before = summary();
      ownerStatus = phase(activity.reviewer);
      workerStatus = phase(activity.worker);
      pendingWorker = roles.coding + " · " + short(activity.worker.bot.name);
      if (summary() === before) return;
      changed();
    } catch { /* Optional display only. */ }
  }
  return { observe, refresh, summary };
}
