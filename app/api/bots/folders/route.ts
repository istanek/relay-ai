import { validateComputerAccess } from "@/lib/team/fixerBot";
import { sameOriginJson } from "@/lib/security/http";
import { workspaceRoot } from "@/lib/tools/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
type FolderPicker = (current: string, title?: string) => Promise<string | null>;

/** Select a draft folder only. Saving the bot is what grants access. */
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403, headers });
  try {
    const body = await request.json();
    const pick = (globalThis as { __sparkChatPickFolder?: FolderPicker }).__sparkChatPickFolder;
    if (!pick) return Response.json({ canBrowse: false, folder: null }, { headers });
    const current = typeof body?.current === "string" && body.current.length <= 4096 ? body.current : workspaceRoot();
    const selected = await pick(current || workspaceRoot(), "Choose a read-only folder for this bot");
    const folder = selected ? validateComputerAccess({ commands: "disabled", readFolders: [selected] }).readFolders[0] : null;
    return Response.json({ canBrowse: true, folder }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not choose a folder." }, { status: 400, headers });
  }
}
