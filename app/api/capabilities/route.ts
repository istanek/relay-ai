import { browserAvailable } from "@/lib/integrations/browserGuidance";
import { listObservations } from "@/lib/storage/db";
import { canRenderPages, searchKeyRejection, searchProvider, searchReady } from "@/lib/tools/search";
import { listWorkspace, workspaceRoot } from "@/lib/tools/workspace";
import { xSearchConfigured } from "@/lib/tools/xSearch";
import { xApiReady } from "@/lib/tools/xApi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What the assistant can actually reach, right now.
 *
 * The kiosk had a strip like this and it was decoration: seven labels for
 * sources that did not exist. Here every line is something the agent really
 * has, and carries its own state - which is the only reason it earns the space
 * back.
 */
function workspaceNote() {
  try {
    const entries = listWorkspace(".", 2);
    const files = entries.filter((entry) => entry.kind === "file").length;
    return files ? `${files} file${files === 1 ? "" : "s"}` : "empty";
  } catch {
    return workspaceRoot();
  }
}

/** A refused key is not "ready": searches then come from DuckDuckGo until the key is replaced (lib/tools/search.ts). */
function searchNote() {
  const provider = searchProvider();
  const label = provider === "google" ? "Google · Serper" : provider === "google-cse" ? "Google · Custom Search" : provider === "ollama" ? "Ollama" : provider;
  if (searchKeyRejection(provider)) return `${label} key rejected · DuckDuckGo until replaced in Settings`;
  return searchReady() ? label : "set up in Settings";
}

export async function GET(request: Request) {
  const conversationId = new URL(request.url).searchParams.get("conversation") ?? "";
  const observations = conversationId ? listObservations(conversationId) : [];
  const archived = observations.reduce((total, row) => total + row.bytes, 0);

  return Response.json({
    capabilities: [
      { id: "search", icon: "search", label: "Web search", note: searchNote(), ready: searchReady() && !searchKeyRejection() },
      { id: "x-search", icon: "search", label: "X.com", ready: xSearchConfigured() || xApiReady(),
        note: xApiReady() ? "X API · selected agent" : xSearchConfigured() ? "configured · read-only" : "set up in Settings" },
      {
        id: "pages",
        icon: "docs",
        label: "Web pages",
        // Plain HTTP always works; the window's own Chromium is the fallback
        // for anything that will not read without running first.
        note: canRenderPages() ? "rendered when needed" : "plain http",
        ready: true,
      },
      {
        id: "browser",
        icon: "globe",
        label: "Browser",
        // The agent's own page on the app's Chromium, in an empty session of its own; main installs it only in the desktop app.
        note: browserAvailable() ? "built-in · private session" : "desktop app only",
        ready: browserAvailable(),
      },
      { id: "files", icon: "folder", label: "Your files", note: "pdf, word, images, text", ready: true },
      {
        id: "workspace",
        icon: "draft",
        label: "Workspace",
        // The one folder it can write to and run things in.
        note: workspaceNote(),
        ready: true,
      },
      {
        id: "archive",
        icon: "list",
        label: "Kept results",
        note: observations.length
          ? `${observations.length} · ${(archived / 1024).toFixed(0)} KB`
          : "nothing yet",
        ready: observations.length > 0,
      },
    ],
  });
}
