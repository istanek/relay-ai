import { integrationBusy } from "@/lib/storage/integrationState";
import { telegramSettings } from "@/lib/integrations/telegramGateway";
import { sameOriginJson } from "@/lib/security/http";
import { publicMcpServers, saveMcpServer, removeMcpServer, listMcpTools, startMcpSignIn, cancelMcpSignIn,
  signOutMcpServer } from "@/lib/integrations/mcpServers";
import { addSkill, listSkills, skillsHome, updateSkill, removeSkill, previewSkill } from "@/lib/tools/skills";
import { settingsStep } from "@/lib/storage/settingsRevision";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
type Picker = (current: string) => Promise<string | null>;
const picker = () => (globalThis as { __sparkChatPickFolder?: Picker }).__sparkChatPickFolder;
function summary() { return { servers: publicMcpServers(), skills: listSkills(), skillsHome: skillsHome(), canBrowse: Boolean(picker()) }; }
export async function GET() { return Response.json(summary(), { headers }); }
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    if (body.action === "telegram") return telegramSettings(body.operation, body.token, body.agentId);
    if (body.action === "browse") { const folder = await picker()?.(String(body.path || skillsHome() || "")); return Response.json({ folder: folder ?? null }, { headers }); }
    if (body.action === "read-skill") return Response.json(previewSkill(String(body.id), typeof body.file === "string" ? body.file : undefined), { headers });
    if (body.action === "mcp-oauth-cancel") { cancelMcpSignIn(String(body.id)); return Response.json(summary(), { headers }); }
    // A completed sign-in or a sign-out replaces the server's session, so neither runs under an active agent.
    if (integrationBusy()) return Response.json({ error: "Finish or stop active agents before changing integrations." }, { status: 409 });
    if (body.action === "mcp-oauth-start") { const started = await startMcpSignIn(String(body.id)); return Response.json({ ...summary(), authorizationUrl: started.authorizationUrl }, { headers }); }
    if (body.action === "mcp-oauth-signout") { const result = await signOutMcpServer(String(body.id)); return Response.json({ ...summary(), revoked: result.revoked }, { headers }); }
    // Saving or removing a server rewrites the saved configuration: the answer says what that did to the revisions the
    // settings editor compares, so its draft stays savable (lib/storage/settingsRevision.ts settingsStep).
    if (body.action === "save-mcp" || body.action === "remove-mcp") {
      const saved = await settingsStep(() => body.action === "save-mcp" ? saveMcpServer(body.server) : removeMcpServer(String(body.id)));
      return Response.json({ ...summary(), settingsStep: saved.settingsStep }, { headers });
    }
    if (body.action === "test-mcp") { const tools = await listMcpTools(String(body.id), request.signal); return Response.json({ ...summary(), tools: tools.map(tool => ({ name: tool.name, description: tool.description })) }, { headers }); }
    else if (body.action === "add-skill") addSkill(body);
    else if (body.action === "toggle-skill") { if (typeof body.enabled !== "boolean") throw new Error("Expected enabled flag."); updateSkill(String(body.id), body.enabled); }
    else if (body.action === "remove-skill") { if (body.deleteFiles !== undefined && typeof body.deleteFiles !== "boolean") throw new Error("Expected deleteFiles flag."); removeSkill(String(body.id), body.deleteFiles === true); }
    else throw new Error("Unknown integration action.");
    return Response.json(summary(), { headers });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
}
