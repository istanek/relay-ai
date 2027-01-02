import type { BotBundle, TransferOptions } from "./botTransferTypes";
import { validBotImage } from "./botImage";
import { ALL_TOOL_NAMES } from "../tools/toolMetadata";
import { parseComputerAccess } from "../security/computerAccessPolicy";
const fail = () => { throw new Error("Invalid configuration file or mapping. Use a Spark bots export (version 1), with valid bot references and bounded fields."); };
const obj = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail();
const str = (value: unknown, max: number, empty = false): string => typeof value === "string" && value.length <= max && !value.includes("\0") && (empty || !!value.trim()) ? value : fail();
const id = (value: unknown) => { const text = str(value, 100); return /^[a-zA-Z0-9_-]+$/.test(text) && !["__proto__", "constructor", "prototype"].includes(text) ? text : fail(); };
const bool = (value: unknown): boolean => typeof value === "boolean" ? value : fail();
const num = (value: unknown, min: number, max: number): number => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : fail();
const arr = (value: unknown, max: number): unknown[] => Array.isArray(value) && value.length <= max ? value : fail();
const unique = (ids: string[]) => { if (new Set(ids).size !== ids.length) fail(); };
export function parseBotBundle(input: unknown): BotBundle {
  const b = obj(input);
  if (b.format !== "spark-bot-config" || b.version !== 1) throw new Error("Unsupported configuration format or version. Export bots and tasks from a compatible Spark release.");
  const bots = arr(b.bots, 20).map(value => {
    const bot = obj(value), endpoint = str(bot.endpoint, 100, true), model = str(bot.model, 300, true);
    if (Boolean(endpoint) !== Boolean(model)) fail(); if (endpoint) id(endpoint);
    const color = str(bot.color, 7), avatar = str(bot.avatar, 16); if (!/^#[0-9a-f]{6}$/i.test(color) || /[<>\r\n]/.test(avatar)) fail();
    if (bot.avatarImage !== undefined && !validBotImage(bot.avatarImage)) fail();
    const tools = bot.tools === undefined ? undefined : arr(bot.tools, ALL_TOOL_NAMES.size).map(value => {
      const name = str(value, 100); if (!ALL_TOOL_NAMES.has(name)) fail(); return name;
    });
    if (tools) unique(tools);
    const computerAccess = bot.computerAccess === undefined ? undefined : parseComputerAccess(bot.computerAccess);
    const checks = bot.jevChecks === undefined ? undefined : obj(bot.jevChecks);
    return { id: id(bot.id), name: str(bot.name, 40), avatar, color, ...(bot.avatarImage ? { avatarImage: bot.avatarImage as string } : {}), description: str(bot.description, 240), instructions: str(bot.instructions, 4000),
      handoffs: bool(bot.handoffs), endpoint, model, teammates: arr(bot.teammates, 19).map(id), ...(tools ? { tools } : {}),
      ...(checks ? { jevChecks: { start: bool(checks.start), assist: bool(checks.assist), review: bool(checks.review) } } : {}),
      ...(computerAccess ? { computerAccess } : {}) };
  });
  if (!bots.length) fail(); unique(bots.map(bot => bot.id));
  for (const bot of bots) { unique(bot.teammates); if (bot.teammates.some(peer => peer === bot.id || !bots.some(candidate => candidate.id === peer))) fail(); }
  const tasks = arr(b.tasks, 100).map(value => {
    const task = obj(value), bot_id = id(task.bot_id); if (!bots.some(bot => bot.id === bot_id)) fail();
    const interval_minutes = num(task.interval_minutes, 0, 525600), cron = str(task.cron, 120, true);
    if ((interval_minutes && interval_minutes < 5) || (cron && interval_minutes)) fail();
    return { id: id(task.id), bot_id, name: str(task.name, 100), prompt: str(task.prompt, 20000), workspace: str(task.workspace, 4000), endpoint: id(task.endpoint), model: str(task.model, 300),
      enabled: bool(task.enabled), next_run: num(task.next_run, 0, 8640000000000000), interval_minutes, cron, timezone: str(task.timezone, 100) };
  });
  unique(tasks.map(task => task.id));
  const connections = arr(b.connections, 140).map(value => {
    const c = obj(value); if (!["openai", "ollama", "anthropic", "unknown"].some(type => c.type === type)) fail();
    return { id: id(c.id), label: str(c.label, 200), type: c.type as BotBundle["connections"][number]["type"], ...(c.keyRequired === undefined ? {} : { keyRequired: bool(c.keyRequired) }) };
  });
  unique(connections.map(c => c.id));
  const defaultChoice = b.defaultChoice === null ? null : { endpoint: id(obj(b.defaultChoice).endpoint), model: str(obj(b.defaultChoice).model, 300) };
  const r = obj(b.requirements); if (r.approvalMode !== "auto" && r.approvalMode !== "ask") fail();
  const exportedAt = str(b.exportedAt, 40); if (!Number.isFinite(Date.parse(exportedAt))) fail();
  return { format: "spark-bot-config", version: 1, exportedAt, redacted: bool(b.redacted), bots, tasks, connections, defaultChoice,
    requirements: { skills: arr(r.skills, 100).map(value => str(value, 100)), mcpServers: arr(r.mcpServers, 16).map(value => str(value, 100)), searchProvider: str(r.searchProvider, 40), images: bool(r.images), approvalMode: r.approvalMode as "auto" | "ask" } };
}
export function parseTransferOptions(value: unknown): TransferOptions {
  const o = obj(value); if (o.mode !== "copy" && o.mode !== "merge") fail();
  const models = arr(o.models, 120).map(value => { const m = obj(value); return { sourceEndpoint: id(m.sourceEndpoint), sourceModel: str(m.sourceModel, 300), endpoint: id(m.endpoint), model: str(m.model, 300) }; });
  const workspaces = arr(o.workspaces, 100).map(value => { const w = obj(value); return { from: str(w.from, 4000), to: str(w.to, 4000) }; });
  unique(models.map(m => JSON.stringify([m.sourceEndpoint, m.sourceModel]))); unique(workspaces.map(w => w.from));
  return { mode: o.mode as "copy" | "merge", models, workspaces };
}
