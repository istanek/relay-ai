import { randomUUID, createHash } from "node:crypto";
import { correctedKinds, lateContractNote, readContract, readContractStatus } from "../harness/contract";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { isAbsolute, basename, extname, dirname, relative } from "node:path";
import { db, getConversation, getRun, getSetting, setSetting, listMessages, listAttachments } from "../storage/db";
import { getBot } from "../team/bots";
import { agentJournalMetadata, listAgentMemories, memoryBotId, memorySafeText } from "../memory/agentMemory";
import { hasGoogleSources } from "./googleWorkspacePolicy";
import { resolveInside, workspaceRoot } from "../tools/workspace";
import { receiptReviewSummary } from "../review/reviewPresentation";
import { maskKnownSecrets } from "../security/secretValues";
import type { RunReceipt } from "../types";
import { listLearnedProcedures } from "../memory/learnedProcedures";
import { listProjectKnowledge } from "../memory/projectKnowledge";

export const OBSIDIAN_FOLDERS = ["Reports", "Markdowns", "Code reviews", "Chats", "Assets", "Agents"];
const setting = "obsidian.vault";
export function obsidianVault() { return getSetting(setting) || ""; }
export function obsidianAutoBackup() { return getSetting("obsidian.autoBackup") === "true"; }
export function setObsidianAutoBackup(enabled: boolean) { setSetting("obsidian.autoBackup", String(enabled)); }
export function obsidianBackupStatus() {
  try { return JSON.parse(getSetting("obsidian.backupStatus") || "null") as { status: string; detail: string; at: number } | null; } catch { return null; }
}

/** Opt-in snapshots of each participating bot's history and notes, without model calls.
 * A disconnected vault never turns a completed/stopped/failed task into another failure. */
export function backupAgentRun(runId: string) {
  if (!obsidianAutoBackup()) return { status: "disabled", files: [] as string[] };
  const vault = obsidianVault(); if (!vault) return { status: "not-configured", files: [] as string[] };
  try {
    if (!statSync(/* turbopackIgnore: true */ vault).isDirectory() || realpathSync(/* turbopackIgnore: true */ vault) !== vault) throw new Error("The configured vault has moved. Select it again in Settings.");
    const run = getRun(runId); if (!run || run.status === "running") return { status: "not-finished", files: [] as string[] };
    const restricted = hasGoogleSources(run.conversation_id);
    const journals = db().prepare("SELECT bot_id, content FROM agent_journal WHERE run_id = ?").all(runId) as { bot_id: string; content: string }[];
    const files: string[] = [];
    for (const journal of journals) {
      const botId = memoryBotId(journal.bot_id);
      const notes = restricted ? [] : listAgentMemories(run.workspace, "", botId);
      const procedures = restricted ? [] : listLearnedProcedures(run.workspace, botId);
      const shared = restricted ? [] : listProjectKnowledge(run.workspace);
      const projectBackup = shared.length ? `\n## Shared project knowledge at task completion\n\nUser-curated project notes available to all bots in this workspace; this snapshot does not prove use in this run.\n\n${shared.map(item =>
        `### ${item.title}\n\n${item.content}\n\nRevision: ${item.revision}\nSource bot: ${item.sourceBotId || "user settings"}\nSource conversation: ${item.sourceConversationId || "user settings or deleted source"}\n`).join("\n")}` : "";
      const procedureBackup = procedures.length ? `\n## Learned procedures at task completion\n\n${procedures.map(item =>
        `### ${item.title}\n\nRevision: ${item.revision} · ${item.status} · ${item.platform}/${item.arch}\nSource run: ${item.sourceRunId || "removed"}\n\nWhen: ${item.when}\n\n${item.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}\n\nChecks: ${item.checks.join("; ")}\nEvidence: ${item.evidence.map(value => `${value.sourceId}: ${value.quote}`).join("; ")}\n`).join("\n")}` : "";
      // memorySafeText masks key-named variables; maskKnownSecrets adds the MCP tokens and env values (lib/security/secretValues.ts).
      const content = restricted ? agentJournalMetadata(runId, botId) : maskKnownSecrets(memorySafeText(`---\nsource: Relay AI\ntype: agent-history\nbot_id: ${JSON.stringify(botId)}\nrun_id: ${JSON.stringify(runId)}\nstatus: ${JSON.stringify(run.status)}\n---\n\n${journal.content}\n## Bot memory at task completion\n\n${notes.map(note => `### ${note.key}\n\n${note.value}\n\nScope: ${note.scope}\nSource conversation: ${note.source_conversation_id || "user settings"}\n`).join("\n") || "No saved notes."}\n`));
      const snapshot = content + maskKnownSecrets(memorySafeText(procedureBackup + projectBackup));
      const digest = createHash("sha256").update(snapshot).digest("hex").slice(0, 16);
      // The same folder an export writes to, so one bot is one folder in the vault rather than two - the id here and
      // the display name there. The id remains the fallback for a bot that has since been deleted.
      const folder = `Agents/${botFolderName(botId)}/History`;
      mkdirSync(resolveInside(folder, vault), { recursive: true });
      const file = `${folder}/${memoryBotId(runId)}-${digest}.md`, destination = resolveInside(file, vault);
      try { writeFileSync(destination, snapshot, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readFileSync(resolveInside(file, vault), "utf8") !== snapshot) throw error;
      }
      files.push(file);
    }
    setSetting("obsidian.backupStatus", JSON.stringify({ status: "saved", detail: `${files.length} bot history snapshot${files.length === 1 ? "" : "s"} saved.`, at: Date.now() }));
    return { status: "saved", files };
  } catch {
    // Keep filesystem errors and credentials out of the UI. The local journal remains available.
    setSetting("obsidian.backupStatus", JSON.stringify({ status: "error", detail: "Automatic backup could not reach or write the vault. Local history is safe; check the folder in Settings.", at: Date.now() }));
    return { status: "error", files: [] as string[] };
  }
}
export function saveObsidianVault(value: unknown) {
  if (value === "") { setSetting(setting, ""); return ""; }
  if (typeof value !== "string" || !isAbsolute(value) || !statSync(value).isDirectory()) throw new Error("Choose an existing Obsidian vault folder.");
  const path = realpathSync(value); setSetting(setting, path); return path;
}
const slug = (value: string) => value.replace(/[<>:"/\\|?*\x00-\x1f#\[\]]/g, "-").replace(/\s+/g, " ").trim().slice(0, 90).replace(/[. ]+$/, "") || "Untitled";
/** A bot's folder in the vault: its display name, because a person browses these. The id when the bot is gone. */
const botFolderName = (botId: string) => { try { return slug(getBot(botId).name); } catch { return slug(botId); } };
const safeText = (value: string) => value.replace(/[\r\n]/g, " ");
const fence = (code: string, language = "") => { const ticks = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(match => match[0].length + 1))); return `${ticks}${language}\n${code}\n${ticks}`; };
const link = (from: string, to: string, label: string) => `[${label}](${relative(dirname(from), to).replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/")})`;

export function exportObsidian(input: { kind: "chat" | "report" | "file"; conversationId?: string; runId?: string; file?: string; root?: string }) {
  const vault = obsidianVault(); if (!vault) throw new Error("Choose your vault in Settings → Obsidian first.");
  if (!statSync(/* turbopackIgnore: true */ vault).isDirectory() || realpathSync(/* turbopackIgnore: true */ vault) !== vault) throw new Error("The configured vault has moved. Select it again in Settings.");
  const run = input.runId ? getRun(input.runId) : null;
  if (input.runId && !run) throw new Error("No such run.");
  if (run?.status === "running") throw new Error("Finish or stop the run before exporting its result.");
  const conversationId = run?.conversation_id || input.conversationId;
  const conversation = conversationId ? getConversation(conversationId) : null;
  if (conversationId && !conversation) throw new Error("No such chat.");
  const created = new Date().toISOString();
  const files: { path: string; content: string | Buffer }[] = [];
  // Everything an export writes lands under the bot that produced it, which is what the vault is browsed by. The
  // display name rather than the id, because a person reads these folders; renaming a bot starts a new folder and
  // leaves the old one, which is the honest outcome of a rename.
  // A file exported with no chat and no run behind it has no bot to belong to, and "Unassigned" says that; slug()
  // would answer "Untitled", which reads as a bot of that name.
  const home = `Agents/${conversation ? botFolderName(conversation.bot_id) : "Unassigned"}`;
  const day = created.slice(0, 10);
  /** Writing uses flag "wx" and never replaces a note, so the name has to be free before the content is built. */
  const unique = (folder: string, stem: string, extension: string) => {
    for (let attempt = 1; attempt <= 50; attempt += 1) {
      const candidate = `${folder}/${stem}${attempt === 1 ? "" : ` (${attempt})`}${extension}`;
      if (!existsSync(resolveInside(candidate, vault))) return candidate;
    }
    // Fifty notes of one name in one day: fall back to what this used to do for every export.
    return `${folder}/${stem} ${created.replace(/[:.]/g, "-")} ${randomUUID().slice(0, 8)}${extension}`;
  };
  const note = (folder: string, title: string) => unique(`${home}/${folder}`, `${day} ${slug(title)}`, ".md");
  const header = (category: string, title: string) => `---\nsource: Relay AI\ntype: ${JSON.stringify(category)}\ncreated: ${JSON.stringify(created)}\n${conversation ? `chat_id: ${JSON.stringify(conversation.id)}\n` : ""}${run ? `run_id: ${JSON.stringify(run.id)}\n` : ""}---\n\n# ${safeText(title)}\n\n`;
  let chatPath = "";
  if (conversation) {
    chatPath = note("Chats", conversation.title);
    const messages = listMessages(conversation.id).filter(message => (message.role === "user" || message.role === "assistant") && message.state !== "rejected");
    const transcript = messages.flatMap(message => {
      const attachments = listAttachments([message.id]);
      if (!message.content && !attachments.length) return [];
      return [`## ${message.role === "user" ? "You" : "Spark"} · ${new Date(message.created).toISOString()}\n\n${message.content}${attachments.length ? `\n\nAttachments (names only): ${attachments.map(item => safeText(item.name)).join(", ")}` : ""}`];
    }).join("\n\n---\n\n");
    // A known key that reached the visible transcript (a user pasted it, a model echoed it) is removed by value, as in
    // receipts and Diagnostics (lib/security/secretValues.ts): an exported note leaves the app.
    files.push({ path: chatPath, content: maskKnownSecrets(header("chat", conversation.title) + "Visible conversation text. Internal reasoning and raw tool payloads are excluded.\n\n" + transcript) });
  }
  let mainPath = chatPath;
  if (input.kind === "report") {
    if (!run || !conversation) throw new Error("A run is required for a report.");
    let receipt: RunReceipt | null; try { receipt = JSON.parse(run.receipt || "null"); } catch { receipt = null; }
    mainPath = note("Reports", receipt?.objective || conversation.title);
    // The same badge and reason as Run details, so a completed run Jev could not verify reads "Jev: not verified" here too.
    const review = receiptReviewSummary(receipt);
    const parts = [header("report", receipt?.objective || conversation.title), link(mainPath, chatPath, "Source chat"), `\nStatus: **${run.status}**${review ? ` · ${review.label}` : ""}\n\nModel: ${safeText(run.model)}\n\nWorkspace: ${safeText(run.workspace)}`];
    if (receipt?.contract) parts.push("## Acceptance criteria\n\n" + readContract(receipt.contract)!.requirements.map(value => `- ${safeText(value.text)}`).join("\n"));
    if (receipt?.verification) parts.push("## Checks\n\n" + receipt.verification.results.map(result => `- ${result.passed ? "Passed" : "Failed"}: ${safeText(result.check.description)} — ${safeText(result.detail)}`).join("\n"));
    const coverage = readContractStatus(receipt?.verification?.acceptanceCoverage);
    if (coverage) parts.push("## Requirement checks\n\n"
      + `${coverage.requirements.filter(requirement => requirement.state === "covered").length}/${coverage.requirements.length} requirements have passing checks. ${coverage.complete ? "" : "Requirement coverage is incomplete."}\n\n`
      + coverage.requirements.map(requirement => `- ${requirement.state === "covered" ? "Passed" : requirement.state === "failed" ? "Failed" : "Unverified"}: ${safeText(requirement.text)} — ${safeText(requirement.detail)}`).join("\n")
      + (lateContractNote(coverage.afterActions) ? `\n\n${lateContractNote(coverage.afterActions)}` : "")
      + (coverage.revisions.length ? "\n\nChecks replaced during the task:\n" + coverage.revisions.map(item => `- ${item.check} replaced ${item.replaces}: ${safeText(item.reason)}`).join("\n") : "")
      + (correctedKinds(coverage.requirements).length ? "\n\nRequirement kinds corrected during the task:\n"
        + correctedKinds(coverage.requirements).map(item => `- ${item.requirement} from ${item.from} to ${item.to}: ${safeText(item.reason)}`)
          .join("\n") : ""));
    if (review) parts.push(`## Semantic review\n\n${review.label}\n\n${review.detail}${receipt?.semanticReview?.status === "unavailable" ? `\n\n${receipt.semanticReview.detail}` : ""}`);
    if (receipt?.changes.length) parts.push("## Changed files\n\n" + receipt.changes.map(change => `- ${safeText(change.path)} · SHA-256 ${change.sha256}`).join("\n"));
    if (receipt?.sources.length) parts.push("## Sources\n\n" + receipt.sources.filter(source => /^https?:\/\//i.test(source.url)).map(source => `- ${source.url}`).join("\n"));
    parts.push("## Result\n\n" + listMessages(conversation.id).filter(message => message.run_id === run.id && message.role === "assistant" && message.content && message.state !== "rejected").map(message => message.content).join("\n\n"));
    files.push({ path: mainPath, content: maskKnownSecrets(parts.join("\n\n")) });
  } else if (input.kind === "file") {
    const root = run?.workspace || workspaceRoot();
    if (input.root !== root) throw new Error("The working folder changed. Reopen the file before exporting.");
    if (!input.file || isAbsolute(input.file) || /(^|[\\/])(\.env[^\\/]*|config\.env|config\.secrets[^\\/]*|credentials[^\\/]*|[^\\/]+\.(pem|key|p12|db|sqlite))$/i.test(input.file)) throw new Error("Choose a workspace document, image or code file.");
    const path = resolveInside(input.file, root), stat = statSync(path), ext = extname(path).toLowerCase();
    if (!stat.isFile() || stat.size > 20 * 1024 * 1024) throw new Error("Exports are limited to 20 MiB per file.");
    const bytes = readFileSync(path), digest = createHash("sha256").update(bytes).digest("hex");
    const image = [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext), markdown = [".md", ".markdown"].includes(ext);
    // A markdown file drops its extension, or the note is called notes.md.md; a code file keeps it, because
    // "demo.js" is what the note is about and "demo" alone would not say which file.
    mainPath = note(image ? "Reports" : markdown ? "Markdowns" : "Code reviews", markdown ? basename(path, ext) : basename(path));
    let body = header(image ? "image" : markdown ? "markdown" : "code-review", basename(path));
    if (chatPath) body += link(mainPath, chatPath, "Source chat") + "\n\n";
    body += `Source file: ${safeText(input.file)}\n\nSnapshot exported: ${created}\n\nSHA-256: ${digest}\n\n`;
    if (image) {
      const asset = unique(`${home}/Assets`, `${day} ${slug(basename(path, ext))}`, ext);
      files.push({ path: asset, content: bytes }); body += "!" + link(mainPath, asset, "Exported image");
    } else {
      if (bytes.length > 2 * 1024 * 1024 || bytes.includes(0)) throw new Error("Text exports are limited to 2 MiB UTF-8 files.");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      body += markdown ? content : "Current file snapshot for review; this export does not certify code correctness.\n\n" + fence(content, ext.slice(1).replace(/[^a-z0-9]/g, ""));
    }
    files.push({ path: mainPath, content: body });
  } else if (input.kind !== "chat") throw new Error("Unknown export category.");
  if (!mainPath) throw new Error("Choose a saved chat or file to export.");
  if (files.reduce((total, file) => total + Buffer.byteLength(file.content), 0) > 32 * 1024 * 1024) throw new Error("This export exceeds 32 MiB. Export a smaller result.");
  // Validate every destination before writing. Never replace an existing note.
  for (const file of files) mkdirSync(dirname(resolveInside(file.path, vault)), { recursive: true });
  const completed: string[] = [];
  try { for (const file of files) { const path = resolveInside(file.path, vault); writeFileSync(path, file.content, { flag: "wx" }); completed.push(path); } }
  catch (error) { for (const path of completed) { try { unlinkSync(resolveInside(path, vault)); } catch { /* Keep the original error. */ } } throw error; }
  return { path: mainPath, files: files.map(file => file.path), vault, bytes: files.reduce((total, file) => total + Buffer.byteLength(file.content), 0) };
}
