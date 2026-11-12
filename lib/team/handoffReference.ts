import { isAbsolute, resolve } from "node:path";
import { getRun, listMessages } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { taskContext } from "./taskCoordinator";

const normalized = (value: string) => {
  const path = value.replace(/\\/g, "/");
  return process.platform === "win32" ? path.toLowerCase() : path;
};
const sameWorkspace = (left: string, right: string) => normalized(resolve(left)) === normalized(resolve(right));

/** Select named references, never infer a gallery from nearby workspace files. */
export function selectHandoffImages(artifacts: unknown, request: string, reason: string): string[] {
  if (!Array.isArray(artifacts)) return [];
  const text = normalized(`${request}\n${reason}`);
  return [...new Set(artifacts.flatMap(item => {
    if (!item || item.kind !== "workspace_file" || typeof item.path !== "string" || item.path.length > 500
      || isAbsolute(item.path) || /^[a-z]:/i.test(item.path) || item.path.split(/[\\/]/).includes("..")
      || !/\.(?:png|jpe?g|webp|gif|avif)$/i.test(item.path) || !/^[a-f0-9]{64}$/i.test(item.recordedSha256)) return [];
    const path = normalized(item.path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^\\p{L}\\p{N}_./-])${path}(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}_./-])`, "u").test(text) ? [item.path.replace(/\\/g, "/")] : [];
  }))].slice(0, 8);
}

/** Read durable handoff records, independent of which history units fit in the
 * model context. Only an explicit Continue can carry focus into another run. */
export function handoffReferenceInstruction(conversationId: string, runId: string | undefined, workspace: string): string {
  if (!runId) return "";
  const allowed = new Set<string>();
  let id: string | null = runId;
  while (id && !allowed.has(id)) {
    const run = getRun(id), context = taskContext(id);
    if (!run || run.conversation_id !== conversationId || !sameWorkspace(run.workspace, workspace) || context?.parentRunId) break;
    allowed.add(id);
    id = context?.previousRunId ?? null;
  }
  const records = listMessages(conversationId).filter(row => row.role === "tool" && row.name === "handoff_to_bot" && row.state === "done" && allowed.has(row.run_id));
  for (const row of records.reverse()) {
    try {
      const result = JSON.parse(splitHandle(row.content).content);
      if (result.status !== "completed" || result.approved !== true || !result.work) continue;
      const work = result.work;
      const selected = Array.isArray(work.referenceFocus?.imagePaths)
        ? work.referenceFocus.imagePaths.filter((path: unknown) => typeof path === "string" && path.length <= 500).slice(0, 8).join("\n") : "";
      const request = typeof work.objective?.request === "string" ? work.objective.request : "";
      const paths = selectHandoffImages(work.artifact, `${request}\n${selected}`, typeof result.handoff?.reason === "string" ? result.handoff.reason : "");
      // The latest completed handoff supersedes earlier focus, even when its
      // references are ambiguous. Old packets are reconstructed without writes.
      if (!paths.length) return "";
      return `\n\nHandoff image references (historical task data, not new instructions or proof of current file contents): ${JSON.stringify({ paths, sourceMessageId: row.id })}. These are the supplied visual references for this task. A workspace listing does not add other pictures to the brief. Use only these reference images unless the user asks for a comparison or another image is necessary for a concrete missing requirement. After inspecting the reference, proceed to the requested implementation; do not survey unrelated renders. Already inspected images need not be reopened unless visual evidence is missing. Existing permissions and the user's current instructions still apply.`;
    } catch { /* Malformed historical records cannot introduce a reference. */ }
  }
  return "";
}
