import { getConversation } from "@/lib/db";
import { renderChatMarkdown } from "@/lib/chatExport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const conversation = getConversation(id);
  if (!conversation) return Response.json({ error: "No such chat." }, { status: 404, headers });
  const markdown = renderChatMarkdown(conversation);
  if (Buffer.byteLength(markdown) > 32 * 1024 * 1024) {
    return Response.json({ error: "This chat exceeds the 32 MiB export limit." }, { status: 413, headers });
  }
  return new Response(markdown, { headers: {
    ...headers,
    "content-type": "text/markdown; charset=utf-8",
    "content-disposition": `attachment; filename="chat-${id.replace(/[^A-Za-z0-9_-]/g, "")}.md"`,
    "x-content-type-options": "nosniff",
  } });
}
