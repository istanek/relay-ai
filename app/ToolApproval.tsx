"use client";
import { useEffect, useState } from "react";
import type { ToolApprovalRequest } from "@/lib/types";
import { STAGE_LABELS } from "@/lib/toolMetadata";
import BotAvatar from "./BotAvatar";

export default function ToolApproval({ conversationId, runId }: { conversationId: string; runId: string }) {
  const [request, setRequest] = useState<ToolApprovalRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/tool-approvals?conversationId=${encodeURIComponent(conversationId)}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not check pending approvals.");
        const data: { approvals: ToolApprovalRequest[] } = await response.json();
        if (!controller.signal.aborted) setRequest(data.approvals.find(item => item.runId === runId) ?? null);
      } catch { /* The next poll recovers; Stop remains available in the composer. */ }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 1000); }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [conversationId, runId]);
  const decide = async (approved: boolean) => {
    if (!request || busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/tool-approvals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: request.id, runId, approved }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save this decision.");
      setRequest(current => current?.id === request.id ? null : current);
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  if (!request) return null;
  const handoff = request.tool === "handoff_to_bot" ? request.handoff : undefined;
  return <section className="sp-tool-approval" aria-label="Approval required">
    <header><strong>{handoff ? "Transfer this task?" : request.risk ? "Approval required even in Auto mode" : "Approval required"}</strong><span>{handoff ? `${handoff.from.name} → ${handoff.to.name}` : STAGE_LABELS[request.tool] || request.tool}</span></header>
    {handoff ? <><div className="sp-routing-bot"><BotAvatar bot={handoff.to} /><div><strong>{handoff.to.name}</strong><p>{handoff.reason}</p></div></div><p>Confirm to open this task with {handoff.to.name}, including its original request and history. Keeping {handoff.from.name} lets the current agent continue.</p></> : <><p>The agent is waiting. Review this action before it runs.</p>
    {request.risk && <p role="note"><strong>Why this pauses:</strong> {request.risk.reason} Matched <code>{request.risk.match}</code>.</p>}<small>Workspace: {request.workspace}</small>
    <details open key={request.id}><summary>Action details</summary><div className="sp-approval-arguments">
      {Object.entries(request.args).map(([key, value]) => <div key={key}><strong>{key.replaceAll("_", " ")}</strong><pre>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre></div>)}
    </div></details></>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" disabled={busy} onClick={() => void decide(false)}>{handoff ? `Keep ${handoff.from.name}` : "Reject and stop"}</button><button type="button" className="sp-approve-once" disabled={busy} onClick={() => void decide(true)}>{busy ? "Saving…" : handoff ? `Transfer to ${handoff.to.name}` : "Approve once"}</button></footer>
  </section>;
}
