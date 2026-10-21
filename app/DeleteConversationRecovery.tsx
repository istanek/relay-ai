"use client";
import { useState } from "react";
import ReleaseWorkspace from "./ReleaseWorkspace";
import { useDialogFocus } from "./useDialogFocus";

export type DeleteRecovery = {
  id: string;
  forget: boolean;
  /** "Also remove it from backups" was ticked: the retry keeps it. */
  backups?: boolean;
  error: string;
  operations: { id: string; runId: string; conversationId: string; tool: string; state: string; started: number; ended: number | null }[];
};

/** Keep the pending deletion available while the user opens the original chat to inspect its actions. */
export default function DeleteConversationRecovery({ recovery, disabled, onClose, onOpenConversation, onRetry }: {
  recovery: DeleteRecovery;
  disabled: boolean;
  onClose: () => void;
  onOpenConversation: (id: string) => void;
  onRetry: () => Promise<string | null>;
}) {
  const [expanded, setExpanded] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const runs = Array.from(new Map(recovery.operations.map(operation => [operation.runId, operation])).values());
  const dialog = useDialogFocus(expanded, busy ? undefined : onClose);
  if (!expanded) return <div className="sp-run-outcome" data-tone="warning" role="status">
    <span>Chat deletion is waiting for your review of an unconfirmed action.</span>
    <button type="button" onClick={() => setExpanded(true)}>Review and finish deleting</button>
    <button type="button" onClick={onClose}>Cancel deletion</button>
  </div>;
  return <div ref={dialog} tabIndex={-1} className="sp-modal" role="dialog" aria-modal="true" aria-label="Review before deleting chat">
    <div className="sp-modal-card">
      <header><h2>Review before deleting</h2><button type="button" aria-label="Cancel deletion" disabled={busy} onClick={onClose}>×</button></header>
      <p role="alert">{recovery.error}</p>
      <p>Open the chat and check what the action did, including any created files or external service result. If its outcome cannot be confirmed, you can explicitly mark it as reviewed below. This does not repeat the action or confirm that it succeeded.</p>
      {runs.map(run => <section key={run.runId} aria-label={`Unconfirmed actions in run ${run.runId}`}>
        <strong>Run {run.runId}</strong>
        <ul>{recovery.operations.filter(operation => operation.runId === run.runId).map(operation => <li key={operation.id}><code>{operation.tool}</code> · outcome unconfirmed</li>)}</ul>
        <button type="button" className="sp-continue" disabled={busy} onClick={() => { setExpanded(false); onOpenConversation(run.conversationId); }}>Open chat to inspect</button>
        <ReleaseWorkspace runId={run.runId} />
      </section>)}
      <p className="sp-modal-note">After review, retry deletion. Messages and run records will be removed; workspace files stay.{recovery.forget && " This also forgets the memories selected with Delete and forget."}{recovery.backups && " It is also removed from the daily backups, as you chose."}</p>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>Cancel deletion</button><button type="button" className="sp-delete-model-confirm" disabled={busy || disabled} onClick={async () => {
        setBusy(true); setError("");
        try { setError(await onRetry() ?? ""); } finally { setBusy(false); }
      }}>{busy ? "Deleting…" : recovery.forget ? "Retry delete and forget" : "Retry delete"}</button></footer>
    </div>
  </div>;
}
