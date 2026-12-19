"use client";

import { useEffect, useState } from "react";
import type { ToolApprovalRequest } from "@/lib/types";
import { APPROVAL_NOTES, STAGE_LABELS } from "@/lib/tools/toolMetadata";
import { portableJson } from "./portableTypes";

export default function PortableApproval({ conversationId, runId }: { conversationId: string; runId: string }) {
  const [approval, setApproval] = useState<ToolApprovalRequest | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const data = await portableJson<{ approvals: ToolApprovalRequest[] }>(`/api/tool-approvals?conversationId=${encodeURIComponent(conversationId)}`, { signal: controller.signal });
        if (!controller.signal.aborted) { setApproval(data.approvals.find(item => item.runId === runId) ?? null); setPollError(""); }
      } catch { if (!controller.signal.aborted) setPollError("Could not check approvals. Retrying; Stop remains available."); }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 1000); }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [conversationId, runId]);
  const decide = async (approved: boolean) => {
    if (!approval || pending) return;
    setPending(true); setError("");
    const id = approval.id;
    try {
      await portableJson("/api/tool-approvals", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, runId: approval.runId, approved }) });
      setApproval(current => current?.id === id ? null : current);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not submit the decision."); }
    finally { setPending(false); }
  };
  if (!approval) return pollError ? <p className="pf-error" role="alert">{pollError}</p> : null;
  // What the action is, in words, as the main app's card says it; the tool's id stays in the details for anyone who
  // wants it, rather than being the thing a non-technical user is asked to judge.
  return <section className="pf-approval" aria-label="Action approval">
    <div className="pf-approval-heading" role="alert"><strong>Allow this action?</strong></div>
    <div className="pf-approval-body" tabIndex={0} role="region" aria-label="Action details">
    <p><strong>{STAGE_LABELS[approval.tool] || "An action by the assistant"}</strong><span className="pf-note"> · one action only</span></p>
    <p className="pf-note">{APPROVAL_NOTES[approval.tool] ?? "Check the details below before allowing it."}</p>
    {approval.requiredReason && <p className="pf-note">{approval.requiredReason}</p>}
    {approval.risk && <p className="pf-note">{approval.risk.reason}</p>}
    <dl><dt>Working folder</dt><dd>{approval.workspace}</dd><dt>Action</dt><dd><code>{approval.tool}</code></dd></dl>
    <div className="pf-approval-args">{Object.entries(approval.args).map(([name, value]) => <div key={name}><strong>{name.replaceAll("_", " ")}</strong><pre>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre></div>)}</div>
    <p className="pf-note">Commands run with your Windows permissions. Denying a command stops this run.</p>
    {(error || pollError) && <p className="pf-error" role="alert">{error || pollError}</p>}
    </div>
    <footer>
      <button type="button" disabled={pending} onClick={() => void decide(false)}>Deny</button>
      <button type="button" className="pf-primary" disabled={pending} onClick={() => void decide(true)}>{pending ? "Saving…" : "Approve once"}</button>
    </footer>
  </section>;
}
