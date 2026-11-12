import type { BotProfile } from "./botTypes";
export type PortableTask = { id: string; bot_id: string; name: string; prompt: string; workspace: string; endpoint: string; model: string; enabled: boolean; next_run: number; interval_minutes: number; cron: string; timezone: string };
export type BotBundle = {
  format: "spark-bot-config"; version: 1; exportedAt: string; redacted: boolean;
  bots: BotProfile[]; tasks: PortableTask[];
  /** keyRequired: the source connection had an API key, which never travels in an export; older exports omit it. */
  connections: { id: string; label: string; type: "openai" | "ollama" | "anthropic" | "unknown"; keyRequired?: boolean }[];
  defaultChoice: { endpoint: string; model: string } | null;
  requirements: { skills: string[]; mcpServers: string[]; searchProvider: string; images: boolean; approvalMode: "auto" | "ask" };
};
export type TransferOptions = { mode: "copy" | "merge"; models: { sourceEndpoint: string; sourceModel: string; endpoint: string; model: string }[]; workspaces: { from: string; to: string }[] };
export type TransferIssue = { severity: "error" | "warning" | "info"; subject: string; message: string; fix: string };
export type TransferReport = {
  token?: string; issues: TransferIssue[]; canImport: boolean; botCount: number; taskCount: number;
  replacingBots: string[]; replacingTasks: string[];
  models: { sourceEndpoint: string; sourceModel: string; endpoint: string; model: string; available: boolean }[];
  workspaces: { from: string; to: string; exists: boolean }[];
};
export const modelReferences = (bundle: BotBundle) => [...new Map([...bundle.bots, ...bundle.tasks].filter(item => item.endpoint && item.model)
  .map(item => [JSON.stringify([item.endpoint, item.model]), { endpoint: item.endpoint, model: item.model }])).values()];
