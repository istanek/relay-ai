"use client";
import { useEffect, useState } from "react";
import type { GoogleAccount, GoogleCleanup, GoogleCleanupRules, GoogleProduct, GoogleService } from "@/lib/integrations/googleWorkspaceTypes";

const defaults: Required<GoogleCleanupRules> = {
  gmail: { match: "newsletters", days: 7, limit: 10 },
  drive: { folder: "", days: 30, limit: 10 },
  calendar: { prefix: "", days: 30, limit: 10 },
};
const products = [
  ["gmail", "Gmail", "Move matching messages to Trash. Starred, important and sent messages stay untouched."],
  ["drive", "Drive", "Trash only unstarred private files directly inside this folder. Folders and shortcuts are excluded."],
  ["calendar", "Calendar", "Cancel past events you organize on your primary calendar. Events with guests and recurring events are excluded."],
] as const;

export default function TaskCleanup({ botId, tools, value, update }: {
  botId: string; tools?: string[]; value?: GoogleCleanup; update: (next?: GoogleCleanup) => void;
}) {
  const [accounts, setAccounts] = useState<GoogleAccount[]>();
  const [opened, setOpened] = useState(!!value);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    fetch("/api/accounts", { cache: "no-store", signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!controller.signal.aborted) setAccounts(response.ok ? data.accounts : []);
    }).catch(() => { if (!controller.signal.aborted) setAccounts([]); });
    return () => controller.abort();
  }, [opened, botId]);
  const account = accounts?.find(item => item.status === "connected" && (!value || item.id === value.accountId));
  const grants = account?.grants.find(item => item.botId === botId)?.services;
  const rules = value?.rules ?? {};
  function change(key: GoogleProduct, patch?: Partial<Required<GoogleCleanupRules>[GoogleProduct]>) {
    const next = { ...rules };
    if (patch) Object.assign(next, { [key]: { ...(rules[key] ?? defaults[key]), ...patch } });
    else delete next[key];
    update(Object.keys(next).length ? { accountId: value?.accountId ?? account!.id, rules: next } : undefined);
  }
  return <section className="task-cleanup">
    <details open={opened} onToggle={event => setOpened(event.currentTarget.open)}>
      <summary>Google cleanup <span>{value ? Object.keys(rules).length + " rules enabled" : "Ask every time"}</span></summary>
      <p className="sp-modal-note">{account?.email || "Connect Google Workspace and grant the agent Read and Delete."}
        {" "}Only matching deletions in this task can run without asking. Other changes still need approval.</p>
      {products.map(([key, title, note]) => {
        const rule = rules[key];
        const allowed = grants?.includes(key) && grants.includes((key + "Delete") as GoogleService)
          && (!tools || tools.includes(key + "_write"));
        return <div key={key} className="task-cleanup-rule">
          <label className="sp-bot-check">
            <input type="checkbox" checked={!!rule} disabled={!rule && !allowed}
              onChange={event => change(key, event.target.checked ? {} : undefined)} />
            {title} · allow cleanup without asking
          </label>
          {!allowed && accounts && <small>Requires {title} Read and Delete in Google Workspace and Google accounts in Tools &amp; access.</small>}
          {rule && <>
            <small>{note}</small>
            {key === "gmail" && <label>Message filter<select value={rules.gmail?.match}
              onChange={event => change(key, { match: event.target.value as "newsletters" | "promotions" })}>
              <option value="newsletters">Newsletters with a List-Unsubscribe header</option>
              <option value="promotions">Gmail Promotions category</option>
            </select></label>}
            {key === "drive" && <label>Drive folder ID or URL<input required value={rules.drive?.folder ?? ""} placeholder="Paste a folder link"
              onChange={event => change(key, { folder: event.target.value.trim().match(/\/folders\/([\w-]+)/)?.[1] ?? event.target.value.trim() })} /></label>}
            {key === "calendar" && <label>Event title starts with<input required minLength={3} maxLength={120} value={rules.calendar?.prefix ?? ""}
              onChange={event => change(key, { prefix: event.target.value })} /></label>}
            <div className="sp-task-fields">
              <label>{key === "gmail" ? "Received in the last (days)" : key === "drive" ? "Days since last edit" : "Days since event ended"}
                <input required type="number" min={1} max={key === "gmail" ? 31 : 3650} value={rule.days || ""}
                  onChange={event => change(key, { days: Number(event.target.value) })} /></label>
              <label>Maximum per run<input required type="number" min={1} max={100} value={rule.limit || ""}
                onChange={event => change(key, { limit: Number(event.target.value) })} /></label>
            </div>
          </>}
        </div>;
      })}
    </details>
  </section>;
}
