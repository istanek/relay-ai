import { listWorkspace, readWorkspaceFile, recentWorkspaceRoots, setWorkspaceRoot, workspaceRoot, workspaceWeight, writeWorkspaceFile,
  resolveInside } from "@/lib/tools/workspace";
import { getRun, listMessages, saveVerification } from "@/lib/storage/db";
import { FileChangeConflict, withIdleWorkspace } from "@/lib/tools/fileChanges";
import { sameOriginJson } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The folder the agent writes to and runs in.
 *
 * `canBrowse` says whether the shell can put a real folder picker on screen.
 * In the window it can; under `npm run dev` in a browser there is nothing to
 * ask, so the UI falls back to typing a path.
 */
type FolderPicker = (current: string) => Promise<string | null>;

const picker = () => (globalThis as { __sparkChatPickFolder?: FolderPicker }).__sparkChatPickFolder;

function summary() {
  const root = workspaceRoot();
  let files = 0;
  try {
    files = listWorkspace(".", 2).filter((entry) => entry.kind === "file").length;
  } catch {
    // A folder that cannot be listed still gets reported by name.
  }
  return { root, files, canBrowse: Boolean(picker()) };
}

export async function GET(request?: Request) {
  const query = request ? new URL(request.url).searchParams : new URLSearchParams();
  const runId = query.get("runId");
  const run = runId ? getRun(runId) : null;
  if (runId && !run) return Response.json({ error: "No such run." }, { status: 404 });
  const root = run?.workspace ?? workspaceRoot();
  try {
    if (query.has("file")) return Response.json({ root, ...readWorkspaceFile(query.get("file")!, root, Number(query.get("line")) || 1, query.get("preview") === "1" || query.get("edit") === "1" ? undefined : 1000) }, { headers: { "cache-control": "no-store" } });
    if (query.has("tree")) {
      const entries = listWorkspace(query.get("path") || ".", 1, root);
      const commands = run ? listMessages(run.conversation_id).filter(row => row.run_id === run.id && row.role === "tool").flatMap(row => {
        try {
          const result = JSON.parse(row.content);
          const command = row.name === "run_command" ? result : ["write_file", "edit_file"].includes(row.name) ? result.verification : null;
          return command ? [{ id: row.id, output: JSON.stringify(command).slice(0, 64000) }] : [];
        } catch { return []; }
      }).slice(-100) : [];
      // What the folder costs, alongside what is in it: a 24 MB generated image looks like a note in a list of names.
      let weight = null;
      try { weight = workspaceWeight(query.get("path") || ".", root); } catch { /* An unreadable folder still lists. */ }
      return Response.json({ root, entries, weight, commands, limited: entries.length >= 500, running: run?.status === "running" }, { headers: { "cache-control": "no-store" } });
    }
    // The folder menu under the message box: the current folder and the ones recent runs worked in.
    if (query.has("recent")) return Response.json({ ...summary(), recent: recentWorkspaceRoots() }, { headers: { "cache-control": "no-store" } });
    return Response.json(summary());
  } catch (error) {
    // A recorded change may outlive its file (for example, a cleaned-up helper).
    // Preserve that distinction from invalid paths and other read failures.
    if (query.has("file") && (error as NodeJS.ErrnoException).code === "ENOENT")
      return Response.json({ code: "file_missing", error: "This file is no longer in the workspace.", root }, { status: 404, headers: { "cache-control": "no-store" } });
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  let folder = "";
  let browse = false;

  let reveal = "";
  let revealRun: string | null = null;

  try {
    const body = await request.json().catch(() => ({}));
    folder = String(body?.folder ?? "").trim();
    browse = Boolean(body?.browse);
    reveal = String(body?.reveal ?? "").trim();
    revealRun = body?.runId ? String(body.runId) : null;
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  // Deleting a user's own files is not this app's job; opening the folder where they are is the
  // smallest thing that lets them do it. The folder is the browser's own - this run's workspace or
  // the current one - and resolveInside is what keeps `reveal` from naming anywhere else.
  if (reveal) {
    try {
      const pinned = revealRun ? getRun(revealRun) : null;
      if (revealRun && !pinned) throw new Error("No such run.");
      const open = (globalThis as { __sparkChatOpenFile?: (path: string) => Promise<string> }).__sparkChatOpenFile;
      if (!open) throw new Error("Opening a folder requires the Spark desktop app.");
      const error = await open(resolveInside(reveal, pinned?.workspace ?? workspaceRoot()));
      if (error) throw new Error(error);
      return Response.json({ opened: true });
    } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
  }

  if (browse) {
    const pick = picker();
    if (!pick) {
      return Response.json(
        { error: "There is no folder picker here. Type the path instead." },
        { status: 409 },
      );
    }
    const chosen = await pick(workspaceRoot());
    // A cancelled dialog is not a failure; nothing changes.
    if (!chosen) return Response.json({ ...summary(), cancelled: true });
    folder = chosen;
  }

  try {
    setWorkspaceRoot(folder);
    return Response.json(summary());
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}

/** Explicit user editing; compare the full file hash before an atomic save. */
export async function PATCH(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    if (typeof body.file !== "string" || typeof body.content !== "string" || typeof body.expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedHash)) throw new Error("Read the full file before editing and supply its SHA-256.");
    if (Buffer.byteLength(body.content) > 2 * 1024 * 1024) throw new Error("Editing is limited to 2 MiB text files.");
    const run = body.runId ? getRun(String(body.runId)) : null;
    if (body.runId && !run) return Response.json({ error: "No such run." }, { status: 404 });
    const root = run?.workspace ?? workspaceRoot();
    if (body.root !== root) throw new Error("The working folder changed. Reopen this file from Workspace.");
    return withIdleWorkspace(root, () => {
      const before = readWorkspaceFile(body.file, root); // existing regular UTF-8 text file only
      if (before.sha256 !== body.expectedHash) return Response.json({ error: "The file changed on disk. Your edits have been kept. Copy them or cancel and reload the file before merging your changes." }, { status: 409 });
      const file = writeWorkspaceFile(body.file, body.content, root, body.expectedHash);
      if (run) saveVerification(run.conversation_id, null);
      return Response.json({ root, ...file }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: error instanceof FileChangeConflict ? 409 : 400 }); }
}
