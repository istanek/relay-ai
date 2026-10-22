"use client";
import { useCallback, useEffect, useState } from "react";
import ReleaseWorkspace from "./ReleaseWorkspace";

type Blocker = { runId: string; conversationId: string | null; title: string; status: string; operations: { id: string; tool: string; state: string; detail: string }[] };
export default function WorkspaceBlockers({ runId, onOpenConversation }: { runId: string; onOpenConversation?: (id: string) => void }) {
  const [blockers, setBlockers] = useState<Blocker[] | null>(null), [error, setError] = useState("");
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/workspace-blockers`, { signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not check the workspace reservation.");
      if (!signal?.aborted) { setBlockers(data.blockers); setError(""); }
    } catch (cause) { if (!signal?.aborted) setError((cause as Error).message); }
  }, [runId]);
  useEffect(() => { const controller = new AbortController(); void refresh(controller.signal); return () => controller.abort(); }, [refresh]);
  return <div className="sp-run-outcome" data-tone="warning" aria-label="Workspace reservation">
    <div>
      <strong>Workspace reservation</strong>
      {error ? <p role="alert">{error}</p> : blockers === null ? <p>Checking which chat holds this workspace…</p>
        : blockers.length === 0 ? <p role="status">This workspace is no longer reserved by another chat. You can continue the task; no earlier action was repeated.</p>
          : blockers.map(blocker => <div key={blocker.runId}>
            <p>{blocker.status === "running" ? "Another chat is still working:" : "An earlier action needs review:"} <strong>{blocker.title}</strong></p>
            {blocker.operations.map(operation => <p key={operation.id}><code>{operation.tool}</code> · {operation.detail}</p>)}
            {blocker.conversationId && onOpenConversation && <button type="button" onClick={() => onOpenConversation(blocker.conversationId!)}>Open the holding chat</button>}
            {blocker.status !== "running" && blocker.status !== "unknown" && <ReleaseWorkspace runId={blocker.runId} onReleased={() => void refresh()} />}
          </div>)}
      <button type="button" onClick={() => void refresh()}>Check reservation again</button>
    </div>
  </div>;
}
