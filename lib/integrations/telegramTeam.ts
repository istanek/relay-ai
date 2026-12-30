import { setTimeout as sleep } from "node:timers/promises";
import type { RunParticipant } from "../types";
import type { TelegramLink } from "../storage/telegramLink";
import { loadingNotice } from "./telegramLocalModels";
import { sendTeamUpdate } from "./telegramApi";

const roles = { owner: "Lead", teammate: "Teammate", coding: "Coding", advisor: "Hybrid advisor", reviewer: "Hybrid source check" };
const short = (value: string) => Array.from(value.replace(/\s+/g, " ").trim()).slice(0, 72).join("");

function description({ role, name, model, connection }: RunParticipant) {
  const actor = role === "advisor" || role === "reviewer" ? "" : " · " + short(name);
  return roles[role] + actor + "\n" + short(model) + " · " + short(connection);
}

// One silent message per admitted task. Edits cannot leak to a later run, block its answer or retry its admission.
export function telegramTeam({ token, chatId }: TelegramLink, signal: AbortSignal) {
  const team = new Map<string, number>();
  let version = 0, publishing = false, started = false, loading = false;
  let messageId: number | undefined;
  async function publish() {
    publishing = started = true;
    try {
      while (!signal.aborted) {
        if (messageId) await sleep(1100, undefined, { signal, ref: false });
        const current = version;
        const lines = [...team].map(([label, count]) => count > 1 ? label + " ×" + count : label);
        const text = lines.join("\n\n");
        const id = await sendTeamUpdate(token, chatId, text, signal, messageId);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        messageId = id;
        if (version === current) return;
      }
    } finally { publishing = false; }
  }
  return (participant: RunParticipant | { role: "loading" }) => {
    if (signal.aborted) return;
    if (participant.role === "loading") {
      if (!loading) void sendTeamUpdate(token, chatId, loadingNotice, signal).catch(() => {});
      loading = true;
      return;
    }
    let label = description(participant);
    if (!team.has(label) && team.size >= 12) label = "Additional assignments";
    team.set(label, (team.get(label) ?? 0) + 1);
    version++;
    if (!publishing && (!started || messageId)) void publish().catch(() => { /* An optional update must never hold up a reply. */ });
  };
}
