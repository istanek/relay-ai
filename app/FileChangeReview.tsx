"use client";
import { useEffect, useMemo, useState } from "react";
import type { FileChange, FileChangeSummary } from "@/lib/tools/fileChanges";
import type { ReviewFile } from "@/lib/types";
import { lineDiff } from "@/lib/platform/lineDiff";

const pathKey = (value: string) => value.replaceAll("\\", "/");
const rootKey = (value: string) => /^[a-z]:[\\/]/i.test(value) ? pathKey(value).replace(/\/$/, "").toLowerCase() : value.replace(/\/$/, "");
export default function FileChangeReview({ target, onSelect, onEditLockChange }: {
  target: ReviewFile; onSelect: (target: ReviewFile) => void; onEditLockChange: (locked: boolean) => void;
}) {
  const [changes, setChanges] = useState<FileChangeSummary[]>([]), [change, setChange] = useState<FileChange | null>(null);
  const [selected, setSelected] = useState(target.changeId || ""), [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [limit, setLimit] = useState(600);
  const [limited, setLimited] = useState(false), [coverage, setCoverage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(""); setChange(null); setConfirm(false);
    void (async () => {
      if (!target.runId) throw new Error("Open a file from a task to see its recorded changes.");
      const response = await fetch(`/api/file-changes?${new URLSearchParams({ runId: target.runId })}`, { signal: controller.signal, cache: "no-store" });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not load file changes.");
      if (controller.signal.aborted) return;
      const list = (data.changes || []) as FileChangeSummary[];
      setChanges(list); setLimited(data.limited === true); setCoverage(typeof data.coverage === "string" ? data.coverage : "");
      const matches = list.filter(item => rootKey(item.root) === rootKey(target.root) && pathKey(item.path) === pathKey(target.path));
      const choice = matches.find(item => item.id === selected) || matches.find(item => item.id === target.changeId) || matches[0];
      if (!choice) return;
      const detailResponse = await fetch(`/api/file-changes?${new URLSearchParams({ id: choice.id })}`, { signal: controller.signal, cache: "no-store" });
      const detail = await detailResponse.json(); if (!detailResponse.ok) throw new Error(detail.error || "Could not load this change.");
      if (rootKey(detail.change?.root || "") !== rootKey(target.root) || pathKey(detail.change?.path || "") !== pathKey(target.path)) throw new Error("The change belongs to another file. Reopen it from the task.");
      if (!controller.signal.aborted) { setSelected(choice.id); setChange(detail.change); setLimit(600); }
    })().catch(cause => { if (!controller.signal.aborted) setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [target.runId, target.root, target.path, target.changeId, selected, revision]);
  const files = useMemo(() => Array.from(new Map([...changes].reverse().map(item => [pathKey(item.path), item])).values()).reverse(), [changes]);
  const history = changes.filter(item => pathKey(item.path) === pathKey(target.path));
  const diff = useMemo(() => {
    if (!change) return null;
    const before = change.before.exists ? change.before.content : "";
    const after = change.after.exists ? change.after.content : "";
    return before !== null && after !== null ? lineDiff(before, after) : null;
  }, [change]);
  const undo = async () => {
    if (!change || busy) return;
    setBusy(true); onEditLockChange(true); setError("");
    try {
      const response = await fetch("/api/file-changes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "undo", id: change.id, expectedAfterHash: change.after.sha256 }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not restore this file.");
      setChange(data.change); setConfirm(false); setRevision(value => value + 1);
    } catch (cause) { setError((cause as Error).message); setConfirm(false); }
    finally { setBusy(false); onEditLockChange(false); }
  };
  return <>
    <div className="sp-change-controls">
      <p className="sp-snapshot-label">Recorded at the time of this change · Current file shows the latest version.</p>
      {files.length > 1 && <label>Files changed in this run<select aria-label="Changed file" disabled={busy} value={pathKey(target.path)} onChange={event => {
        const file = files.find(item => pathKey(item.path) === event.target.value);
        if (file) onSelect({ kind: "file", path: file.path, root: file.root, runId: target.runId, changeId: file.id, view: "changes" });
      }}>{files.map(file => <option key={file.path} value={pathKey(file.path)}>{file.path}</option>)}</select></label>}
      {history.length > 1 && <label>Change<select aria-label="Recorded change" value={selected} disabled={busy} onChange={event => setSelected(event.target.value)}>{history.map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {item.kind} · {new Date(item.createdAt).toLocaleTimeString()}{item.undoneAt ? " · reverted" : ""}</option>)}</select></label>}
      <div className="sp-change-actions"><span>{change ? `${change.kind === "created" ? "New file" : change.kind === "deleted" ? "Deleted file" : "Recorded change"}${change.undoneAt ? " · Reverted" : ""}` : "Recorded changes"}</span><button type="button" disabled={loading || busy} onClick={() => setRevision(value => value + 1)}>Refresh changes</button></div>
    </div>
    {error && <p className="sp-review-notice" role="alert">{error}</p>}
    {loading ? <p className="sp-review-empty" role="status">Loading changes…</p> : !change ? <p className="sp-review-empty">No before-and-after snapshot is available for this file. Older runs and changes made by commands may only have their current contents.</p> : <>
      <div className="sp-change-summary"><span>{diff && !diff.tooLarge ? <><b data-kind="added">+{diff.added}</b><b data-kind="removed">−{diff.removed}</b> lines</> : "Snapshot details"}</span><button type="button" disabled={!change.canUndo || busy} onClick={() => setConfirm(value => !value)}>{change.undoneAt ? "Reverted" : "Undo this change"}</button></div>
      {change.undoReason && <p className="sp-change-note" role="status">{change.undoReason}</p>}
      {confirm && <div className="sp-change-confirm" role="group" aria-label="Confirm undo"><p>{change.before.exists ? "Restore the previous version of this file?" : "Delete the file created by this change?"} Newer edits will prevent this action.</p><button type="button" disabled={busy} onClick={() => void undo()}>{busy ? "Restoring…" : "Confirm undo"}</button><button type="button" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button></div>}
      {diff?.lineEndingsChanged && <p className="sp-change-note">Line endings changed. The text of each line is the same.</p>}
      {diff?.simplified && <p className="sp-change-note">Large replacement shown as one block to keep the review responsive.</p>}
      {diff && !diff.tooLarge ? <div className="sp-change-diff" tabIndex={0} role="region" aria-label="File changes"><div className="sp-change-diff-heading"><span>Before</span><span>After</span><span>Change</span></div>{diff.lines.slice(0, limit).map((line, index) => <div className="sp-change-line" data-kind={line.kind} key={index}><span className="sp-change-number">{line.before}</span><span className="sp-change-number">{line.after}</span><span className="sp-change-sign" aria-label={line.kind === "added" ? "Added" : line.kind === "removed" ? "Removed" : undefined}>{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span><code>{line.text || " "}</code></div>)}{limit < diff.lines.length && <button type="button" className="sp-change-more" onClick={() => setLimit(value => value + 600)}>Show next {Math.min(600, diff.lines.length - limit)} lines ({diff.lines.length - limit} remaining)</button>}</div> : <p className="sp-review-empty">{diff?.tooLarge ? "This file has too many lines for inline comparison. Open Current file to inspect it." : change.unavailableReason || "Text snapshots are unavailable for this change."}</p>}
    </>}
    <footer className="sp-change-coverage">{coverage || "Snapshots cover agent file writes and edits. Changes made by shell commands are not recorded here."}{limited && " Only the most recent recorded changes are listed."}</footer>
  </>;
}
