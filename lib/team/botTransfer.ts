import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { bots, writeBotProfiles } from "./bots";
import { db, dbPath, forgetTaskCommands, getSetting, releaseTaskCommands } from "../storage/db";
import { scheduledTasks } from "./scheduledTasks";
import { readConfig, resolveEndpoint } from "../models/provider";
import { listModels } from "../models/modelDiscovery";
import { savedModelChoice } from "../models/modelChoice";
import { listLocalModels } from "../models/localModels";
import { workspaceRoot } from "../tools/workspace";
import { nextCron } from "./cronSchedule";
import { listSkills } from "../tools/skills";
import { mcpServers, mcpRequirements } from "../integrations/mcpServers";
import { connectionSettings } from "../models/connections";
import { harnessSettings } from "../storage/harnessSettings";
import { parseBotBundle, parseTransferOptions } from "./botTransferValidation";
import { modelReferences, type BotBundle, type TransferOptions, type TransferReport } from "./botTransferTypes";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hasKey = (key?: string) => Boolean(key && key !== "not-needed");
const defaultChoice = () => savedModelChoice() || (readConfig().defaultModel ? { endpoint: readConfig().endpoints[0]?.id || "", model: readConfig().defaultModel } : null);
const requirements = (): BotBundle["requirements"] => ({ skills: listSkills().filter(s => s.enabled).map(s => s.name), mcpServers: mcpServers().filter(s => s.enabled).map(s => s.name),
  searchProvider: connectionSettings().searchProvider, images: Boolean(connectionSettings().imageEndpoint), approvalMode: harnessSettings().approvalMode });
// Secrets participate only in a one-way stale-state fingerprint, never in the response.
const revision = () => digest({ database: dbPath(), bots: bots(), tasks: scheduledTasks(), providers: readConfig(), choice: defaultChoice(), workspace: workspaceRoot(), requirements: requirements(),
  mcp: process.env.SPARK_MCP_SERVERS, discovery: getSetting("ollama.discovered"), settings: harnessSettings() });
export function exportBotBundle(): BotBundle {
  const profiles = bots(), tasks = scheduledTasks().map(({ id, bot_id, name, prompt, workspace, endpoint, model, enabled, next_run, interval_minutes, cron, timezone }) =>
    ({ id, bot_id, name, prompt, workspace, endpoint, model, enabled: Boolean(enabled), next_run, interval_minutes, cron, timezone }));
  const choice = defaultChoice();
  const ids = [...new Set([...profiles, ...tasks, ...(choice ? [choice] : [])].map(item => item.endpoint).filter(Boolean))];
  const bundle: BotBundle = { format: "spark-bot-config", version: 1, exportedAt: new Date().toISOString(), redacted: false, bots: profiles, tasks,
    // Whether a connection had a key, never the key: the import then lists what to enter again (inspect below).
    connections: ids.map(id => { try { const e = resolveEndpoint(id); return { id, label: e.label, type: e.type, keyRequired: hasKey(e.apiKey) }; } catch { return { id, label: id, type: "unknown" }; } }),
    defaultChoice: choice, requirements: requirements() };
  const raw = JSON.stringify(bundle); let safe = raw;
  for (const secret of [...Object.entries(process.env).filter(([name]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name)).map(([, value]) => value), ...readConfig().endpoints.map(e => e.apiKey), ...mcpServers().flatMap(s => [s.token, ...Object.values(s.env)])]) {
    if (secret && secret !== "not-needed" && secret.length >= 8) safe = safe.replaceAll(JSON.stringify(secret).slice(1, -1), "[redacted]");
  }
  return parseBotBundle({ ...JSON.parse(safe), redacted: safe !== raw });
}
export function transferDestinations() {
  return { connections: readConfig().endpoints.map(({ id, label, type }) => ({ id, label, type })), workspace: workspaceRoot(), bots: bots().map(({ id, name }) => ({ id, name })) };
}
function mappedModel(options: TransferOptions, endpoint: string, model: string) {
  const mapping = options.models.find(m => m.sourceEndpoint === endpoint && m.sourceModel === model);
  return mapping ? { endpoint: mapping.endpoint, model: mapping.model } : { endpoint, model };
}
const localPath = (path: string) => isAbsolute(path) && !/^[\\/]{2}/.test(path) && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path));
function folderStatus(path: string) {
  if (!localPath(path)) return false;
  try { if (!statSync(path).isDirectory()) return false; accessSync(path, constants.R_OK | constants.W_OK); return true; } catch { return false; }
}

async function inspect(bundle: BotBundle, options: TransferOptions, signal?: AbortSignal): Promise<TransferReport> {
  const report: TransferReport = { canImport: true, issues: [], botCount: bundle.bots.length, taskCount: bundle.tasks.length, replacingBots: [], replacingTasks: [], models: [], workspaces: [] };
  const issue = (severity: "error" | "warning" | "info", subject: string, message: string, fix = "") => report.issues.push({ severity, subject, message, fix });
  const currentBots = bots(), currentTasks = scheduledTasks(), refs = modelReferences(bundle);
  if (options.models.some(m => !refs.some(r => r.endpoint === m.sourceEndpoint && r.model === m.sourceModel)) || options.workspaces.some(w => !bundle.tasks.some(t => t.workspace === w.from))) throw new Error("Mappings must refer to this export.");
  if (options.mode === "merge") {
    report.replacingBots = bundle.bots.filter(b => currentBots.some(c => c.id === b.id)).map(b => b.name);
    report.replacingTasks = bundle.tasks.filter(t => currentTasks.some(c => c.id === t.id)).map(t => t.name);
    if ((report.replacingBots.length || report.replacingTasks.length) && db().prepare("SELECT 1 FROM runs WHERE status='running' LIMIT 1").get()) issue("error", "Active agents", "An agent is running while this import would update existing configuration.", "Finish or stop active agents, then check again.");
    if (bundle.tasks.some(t => currentTasks.some(c => c.id === t.id && (c.active_run || c.run_requested)))) issue("error", "Queued tasks", "An existing task to update is active or queued.", "Stop or cancel the queued task before importing.");
    if (report.replacingBots.length || report.replacingTasks.length) issue("warning", "Existing configuration", "Matching IDs will be updated. Existing chats and run history stay; updated tasks become paused.", "Choose Create copies to keep existing bot and task settings unchanged.");
  }
  if (currentBots.length + bundle.bots.length - report.replacingBots.length > 20) issue("error", "Bot limit", "This import would exceed 20 bots.", "Choose Update matching IDs or reduce the exported bot set.");
  for (const bot of bundle.bots) if (bot.computerAccess || options.mode === "merge" && currentBots.some(current => current.id === bot.id && current.computerAccess)) {
    issue("warning", `Computer access: ${bot.name}`, "Protected computer access is retained, but command permission and additional folder grants will be reset on this computer.", "Review Bot settings > Computer access after import. Commands start disabled and no extra folders are granted.");
  }
  if (currentTasks.length + bundle.tasks.length - report.replacingTasks.length > 100) issue("error", "Task limit", "This import would exceed 100 tasks.", "Choose Update matching IDs or remove unused tasks first.");
  const bindings = refs.map(ref => ({ sourceEndpoint: ref.endpoint, sourceModel: ref.model, ...mappedModel(options, ref.endpoint, ref.model), available: false }));
  const inherited = bundle.bots.some(bot => !bot.endpoint), choice = defaultChoice();
  if (inherited && !choice) issue("warning", "App default model", "Some bots inherit a model, but this computer has no selected default.", "Choose a model in the chat model picker or set a model on each bot.");
  if (inherited && digest(choice) !== digest(bundle.defaultChoice)) issue("warning", "App default model", "Bots using the app default will inherit this computer's model, which differs from the export.", "Review the destination default model or assign each bot a specific model after import.");
  const check = [...bindings, ...(inherited && choice ? [{ sourceEndpoint: "App default", sourceModel: choice.model, ...choice, available: false }] : [])];
  const listed = new Map(await Promise.all([...new Set(check.map(m => m.endpoint))].map(async id => {
    signal?.throwIfAborted();
    try { const endpoint = resolveEndpoint(id); return [id, { endpoint, result: await listModels(endpoint) }] as const; }
    catch { return [id, null] as const; }
  })));
  signal?.throwIfAborted();
  const localModels = listLocalModels();
  for (const binding of check) {
    const subject = `${binding.sourceEndpoint} / ${binding.sourceModel}`, target = listed.get(binding.endpoint);
    if (!target) { issue("warning", subject, `Connection ${binding.endpoint} is not configured on this computer.`, "Add it in Settings > Connections, supply credentials there, then check again; or map to an existing connection."); continue; }
    const source = bundle.connections.find(c => c.id === binding.sourceEndpoint);
    if (source && source.type !== "unknown" && source.type !== target.endpoint.type) issue("warning", subject, "The destination uses a different provider protocol.", "Confirm that the chosen model and connection are intentional.");
    binding.available = target.result.models.includes(binding.model);
    if (binding.available) continue;
    let local = false; try { local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(target.endpoint.baseUrl).hostname); } catch { /* Unknown connection. */ }
    const file = local && localModels.find(m => m.name === binding.model || basename(m.file) === binding.model);
    if (file) issue("warning", subject, "A matching local GGUF file exists, but this connection is not serving that model.", `${existsSync(file.server) ? "Load" : "Install the llama.cpp runtime in Settings > Local models, then load"} the model in Settings > Local models. Confirm its served model name and check again.`);
    else issue("warning", subject, target.result.error ? "The model list could not be verified on this connection." : `Model ${binding.model} is not advertised by this connection.`,
      target.endpoint.type === "ollama" ? "Start or reconnect Ollama, download the model on that Ollama server if needed, and check its exact tag. Cloud models need account access; then check again."
      : local ? "Download/import and load the model in Settings > Local models or in your local server, then select its served name and check again."
      : "Check Settings > Connections, API credentials and account access. Choose an available model and check again. Some services do not expose every model in their catalog.");
  }
  // Keys never travel in an export (lib/security/secretStore.ts): each connection that had one asks for it here, where it maps to.
  const keysNeeded = new Map<string, string>();
  for (const binding of bindings) {
    if (!bundle.connections.find(c => c.id === binding.sourceEndpoint)?.keyRequired || keysNeeded.has(binding.endpoint)) continue;
    const here = listed.get(binding.endpoint)?.endpoint;
    if (!here || !hasKey(here.apiKey)) keysNeeded.set(binding.endpoint, here?.label ?? binding.endpoint);
  }
  for (const [id, label] of keysNeeded) issue("warning", `API key: ${label}`, `This connection used an API key on the source computer. Keys are never exported${listed.get(id) ? ", and none is saved for it here" : ""}.`,
    `Enter its key in Settings > Connections${listed.get(id) ? ` > ${label}` : ` after adding connection ${id}`}, then check again.`);
  report.models = bindings;
  for (const from of new Set(bundle.tasks.map(t => t.workspace))) {
    const to = options.workspaces.find(w => w.from === from)?.to || from, exists = folderStatus(to);
    report.workspaces.push({ from, to, exists });
    if (!localPath(to)) issue("error", from, "This path is not an absolute local folder on this operating system. Network paths are not probed.", "Map it to an absolute local workspace folder on this computer.");
    else if (!exists) issue("warning", to, "The workspace is missing or is not a readable, writable folder.", "Create or choose an accessible folder and copy the needed files before enabling tasks.");
    if (to !== from) issue("warning", from, `Workspace will change to ${to}. Paths embedded in instructions are kept verbatim.`, "Review file paths in the imported instructions; copy required files separately.");
  }
  for (const task of bundle.tasks) {
    if (task.cron) { try { nextCron(task.cron, task.timezone, Date.now()); } catch { issue("error", task.name, "Invalid cron expression or time zone.", "Correct the schedule on the source computer and export again."); } }
    else if (task.next_run <= Date.now()) issue("warning", task.name, "The saved start time is in the past.", "Edit the start time before enabling it. Enabling an overdue one-time/interval task can start it immediately.");
  }
  const current = requirements(), skills = listSkills();
  for (const name of bundle.requirements.skills) if (!skills.some(s => s.name === name && s.enabled && !s.error)) issue("warning", `Skill: ${name}`, "This enabled source skill is missing, disabled or unreadable here.", "Install/import and enable the skill in Settings > Skills. Skill files are not in this export.");
  for (const name of bundle.requirements.mcpServers) {
    const server = mcpServers().find(s => s.name === name && s.enabled), ready = server && mcpRequirements(server);
    if (!ready || ready.missing.length || ready.oauth) issue("warning", `MCP: ${name}`, "The source integration is missing, disabled or needs authentication.", "Configure and test it in Settings > Accounts and MCP → MCP servers. Credentials and server commands are not imported.");
  }
  if (bundle.requirements.searchProvider !== current.searchProvider) issue("warning", "Web search", `Source uses ${bundle.requirements.searchProvider}; this computer uses ${current.searchProvider}.`, "Review Settings > Jev, X & search if a task depends on that provider.");
  const services = connectionSettings(), searchReady = current.searchProvider === "duckduckgo" || ({ brave: services.braveKeyConfigured, google: services.serperKeyConfigured, "google-cse": services.googleKeyConfigured && !!services.googleSearchEngineId, ollama: services.ollamaSearchKeyConfigured, searxng: !!services.searxngUrl } as Record<string, unknown>)[current.searchProvider];
  if (!searchReady) issue("warning", "Web search credentials", "This computer's selected search provider is missing configuration or credentials.", "Complete and test Settings > Jev, X & search before running research tasks.");
  if (bundle.requirements.images && !current.images) issue("warning", "Image generator", "The source has an image service; this computer does not.", "Configure Settings > Image generator before running image tasks.");
  if (bundle.requirements.approvalMode !== current.approvalMode) issue("warning", "Approval mode", `This computer keeps ${current.approvalMode} mode; the source used ${bundle.requirements.approvalMode}.`, "Review Settings > Agent before enabling tasks. Import never changes approval permissions.");
  if (bundle.redacted) issue("warning", "Redacted values", "Known credentials were removed from the exported text.", "Review [redacted] placeholders; configure secrets on this computer outside bot instructions.");
  issue("info", "Scope of checks", "Model catalogs, folders, schedules and declared shared services are checked without running tasks or inference.", "Copy local files separately. Test required tools/skills and review paths in instructions; catalog presence does not prove runtime, hardware capacity, tool support or account quota.");
  report.canImport = !report.issues.some(i => i.severity === "error"); return report;
}
type Preview = { bundle: BotBundle; options: TransferOptions; report: TransferReport; revision: string; expires: number };
const shared = globalThis as typeof globalThis & { sparkBotTransferPreviews?: Map<string, Preview> };
const previews = (): Map<string, Preview> => shared.sparkBotTransferPreviews ??= new Map<string, Preview>();
export async function previewBotImport(input: unknown, mappings: unknown, signal?: AbortSignal) {
  const bundle = parseBotBundle(input), options = parseTransferOptions(mappings), before = revision();
  const report = await inspect(bundle, options, signal);
  if (before !== revision()) throw new Error("Local configuration changed during the check. Check compatibility again.");
  const cache = previews(); for (const [key, value] of cache) if (value.expires < Date.now()) cache.delete(key);
  if (cache.size >= 10) cache.delete(cache.keys().next().value!);
  const token = randomUUID(); cache.set(token, { bundle, options, report, revision: before, expires: Date.now() + 10 * 60000 });
  return { ...report, token };
}
export async function importBotBundle(token: string, signal?: AbortSignal) {
  const preview = previews().get(token); previews().delete(token); // Claim once before any await.
  if (!preview || preview.expires < Date.now()) throw new Error("This import preview expired or was already used. Check compatibility again.");
  if (revision() !== preview.revision) throw new Error("Local configuration changed. Check compatibility again before importing.");
  const current = await inspect(preview.bundle, preview.options, signal);
  if (!current.canImport || digest(current) !== digest(preview.report)) throw new Error("Compatibility changed or has blocking issues. Check compatibility again before importing.");
  signal?.throwIfAborted();
  db().exec("BEGIN IMMEDIATE");
  try {
    if (revision() !== preview.revision) throw new Error("Local configuration changed. Check compatibility again before importing.");
    const { bundle, options } = preview, botIds = new Map(bundle.bots.map(bot => [bot.id, options.mode === "copy" ? randomUUID() : bot.id]));
    const profiles = bots(), mappedBots = bundle.bots.map(bot => ({ ...bot, id: botIds.get(bot.id)!, teammates: bot.teammates.map(id => botIds.get(id)!),
      ...(bot.computerAccess || profiles.some(current => current.id === botIds.get(bot.id) && current.computerAccess)
        ? { computerAccess: { commands: "disabled" as const, readFolders: [] } } : {}),
      ...(bot.endpoint ? mappedModel(options, bot.endpoint, bot.model) : {}) }));
    writeBotProfiles([...profiles.filter(bot => !mappedBots.some(b => b.id === bot.id)), ...mappedBots], { author: "import", change: "imported" }, profiles);
    const insert = db().prepare(`INSERT INTO scheduled_tasks (id,bot_id,name,prompt,workspace,endpoint,model,enabled,next_run,interval_minutes,cron,timezone,created) VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET bot_id=excluded.bot_id,name=excluded.name,prompt=excluded.prompt,workspace=excluded.workspace,endpoint=excluded.endpoint,model=excluded.model,enabled=0,next_run=excluded.next_run,interval_minutes=excluded.interval_minutes,cron=excluded.cron,timezone=excluded.timezone,run_requested=0,last_error='',unattended_commands=0`);
    for (const task of bundle.tasks) {
      const model = mappedModel(options, task.endpoint, task.model), workspace = options.workspaces.find(w => w.from === task.workspace)?.to || task.workspace;
      const id = options.mode === "copy" ? randomUUID() : task.id;
      insert.run(id, botIds.get(task.bot_id)!, task.name, task.prompt, workspace, model.endpoint, model.model, task.next_run, task.interval_minutes, task.cron, task.timezone, Date.now());
      // An import brings no allowed commands, and a task it replaces keeps none: they were allowed for what it was.
      forgetTaskCommands(id); releaseTaskCommands(id);
    }
    db().exec("COMMIT"); return { bots: bots(), importedBots: mappedBots.length, importedTasks: bundle.tasks.length, issues: current.issues };
  } catch (error) { db().exec("ROLLBACK"); throw error; }
}
