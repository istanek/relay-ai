import { sameOriginJson } from "@/lib/http";
import { obsidianVault, saveObsidianVault, exportObsidian, OBSIDIAN_FOLDERS } from "@/lib/obsidian";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const picker = () => (globalThis as { __sparkChatPickFolder?: (current: string) => Promise<string | null> }).__sparkChatPickFolder;
export async function GET() { return Response.json({ vault: obsidianVault(), folders: OBSIDIAN_FOLDERS, canBrowse: Boolean(picker()) }, { headers }); }
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try { const body = await request.json();
    if (body.action === "browse") return Response.json({ folder: await picker()?.(obsidianVault()) ?? null }, { headers });
    if (body.action === "save") return Response.json({ vault: saveObsidianVault(body.vault) }, { headers });
    if (body.action === "export") return Response.json(exportObsidian(body), { headers });
    throw new Error("Unknown Obsidian action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
}
