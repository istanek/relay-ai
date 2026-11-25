"use client";
import WorkerResults from "./WorkerResults";
import { correctedKinds, readContract, readContractStatus } from "@/lib/harness/contract";
import TaskOversight from "./TaskOversight";
import StageAttachments from "./StageAttachments";
import ReleaseWorkspace from "./ReleaseWorkspace";
import WorkspaceBlockers from "./WorkspaceBlockers";
import ResearchChecksView, { sourceCheckIds } from "./ResearchChecksView";
import { memo, useMemo, useState } from "react";
import { ExportObsidianButton } from "./ObsidianSettings";
import type { AgentRun, Attachment, RunReceipt, RunStats, ToolStageState } from "@/lib/types";
import type { ReviewFile } from "./CodeReview";
import { isMarkdown, isImage, OpenFileButton } from "./ArtifactPreview";
import { declaredArtifactsFromRun, websiteArtifactsFromRun } from "@/lib/client/chatTurns";
import { verificationScope } from "@/lib/review/verificationScope";
type Stage = { id: string; label: string; detail?: string; state: ToolStageState; attachments?: Attachment[] };
import { continuationBrief, isReviewReason, reviewGapNotes, reviewRows, receiptReviewSummary, runNotice } from "@/lib/review/reviewPresentation";

import MemoryActivity from "./MemoryActivity";
const NO_STAGES: Stage[] = [];

/** Memoised with ChatTurn: a long chat renders its receipts again only when that turn changes. */
export default memo(function RunReceiptView({ run, stats, error, steps, stages = NO_STAGES, onContinue, onReviewFile, onOpenConversation }: { run?: AgentRun; stats?: RunStats | null; error?: string | null; steps: number; stages?: Stage[]; onContinue?: (brief?: string) => void; onReviewFile?: (target: ReviewFile) => void; onOpenConversation?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const receipt = useMemo(() => {
    try { return JSON.parse(run?.receipt || "null") as RunReceipt | null; } catch { return null; /* Retain the outcome even without a valid receipt. */ }
  }, [run?.receipt]);
  const websites = useMemo(() => run ? websiteArtifactsFromRun(run, receipt) : [], [run, receipt]);
  const websitePaths = new Set(websites.map(file => file.path));
  const outputs = useMemo(() => run ? declaredArtifactsFromRun(run, receipt).filter(file => !websites.some(site => site.path === file.path)
    && !receipt?.changes.some(change => change.path.replaceAll("\\", "/") === file.path)) : [], [run, receipt, websites]);
  const sources = useMemo(() => Array.from(new Map((receipt?.sources ?? []).map(source => [source.url, source])).values()), [receipt]);
  const commands = useMemo(() => (receipt?.commands ?? []).filter(command => typeof command?.command === "string"), [receipt]);
  const verification = receipt?.verification, notice = runNotice(run, error), review = receiptReviewSummary(receipt);
  const coverage = readContractStatus(verification?.acceptanceCoverage);
  const contract = readContract(receipt?.contract);
  const evidenceScope = verificationScope(verification);
  const coveredRequirements = coverage?.requirements.filter(requirement => requirement.state === "covered").length ?? 0;
  const codingWorkers = receipt?.codingWorkers ?? [];
  const workerChanges = codingWorkers.reduce((total, worker) => total + (worker.recordedChanges ?? 0), 0);
  const unknownWorkerChanges = codingWorkers.some(worker => worker.recordedChanges === null);
  const brief = useMemo(() => continuationBrief(receipt?.semanticReview), [receipt]);
  const researchIds = useMemo(() => receipt?.semanticReview ? sourceCheckIds(receipt.semanticReview) : new Set<string>(), [receipt]);
  // tokensPerSecond divides by the whole run, tools and review included; the model's own rate is shown beside it when measured.
  const generation = typeof stats?.speed?.decodeTps === "number" ? stats.speed.decodeTps : null;
  if (!run && !stats && !error) return null;
  // A run the reviewer held back resumes with what the reviewer said, not with the same sentence every other run gets.
  // Beside the banner that tells the owner to use it, not inside the closed details; and not at all where it would meet
  // the same refused key or missing setting again (runNotice canContinue).
  const continueButton = (notice ? notice.canContinue !== false : run?.status === "needs_review") && onContinue
    ? <button type="button" className="sp-continue" onClick={() => onContinue(brief ?? undefined)}>{brief ? "Continue and address the review" : "Continue task"}</button> : null;
  return <div className="sp-run-result">
    {!!websites.length && <div className="sp-changed-files" role="group" aria-label="Website"><strong>{websites.length === 1 ? "Website" : "Websites"}</strong>{websites.map(target =>
      <div className="sp-artifact-chip" key={target.path}>{onReviewFile ? <button type="button" className="sp-review-file" aria-label={`Review ${target.path}`} onClick={() => onReviewFile(target)}><span>{target.path}</span><small>Source</small></button> : <span>{target.path}</span>}<OpenFileButton target={target} label="Open website ↗" /></div>
    )}</div>}
    {!!outputs.length && <div className="sp-changed-files" role="group" aria-label="Outputs"><strong>Outputs</strong>{outputs.map(target =>
      <div className="sp-artifact-chip" key={target.path}>{onReviewFile ? <button type="button" className="sp-review-file" aria-label={`Review ${target.path}`} onClick={() => onReviewFile(target)}><span>{target.path}</span><small>Review</small></button> : <span>{target.path}</span>}<OpenFileButton target={target} /></div>
    )}</div>}
    {!!receipt?.changes.length && run && onReviewFile && <div className="sp-changed-files" aria-label="Changed files">{Array.from(new Map(receipt.changes.map(change => [change.path, change])).values()).filter(change => !websitePaths.has(change.path.replaceAll("\\", "/"))).map(change =>
      <div className="sp-artifact-chip" key={change.path}><button type="button" className="sp-review-file" aria-label={`Review ${change.path}`} onClick={() => onReviewFile({ kind: "file", path: change.path, root: run.workspace, runId: run.id, sha256: change.sha256, changeId: change.changeId, view: isMarkdown(change.path) || isImage(change.path) || !change.changeId ? "current" : "changes" })}><span aria-hidden="true">‹/›</span><span>{change.path}</span><small>{isMarkdown(change.path) || isImage(change.path) ? "Preview" : change.changeId ? "Changes" : "Review"}</small></button><OpenFileButton target={{ kind: "file", path: change.path, root: run.workspace, runId: run.id }} /></div>
    )}</div>}
    {/* Pictures the run only looked at. They are not changes, so they get their own row rather than a wrong label, and
        the same two buttons: open the panel, or hand the file to the image viewer. */}
    {run && onReviewFile && (() => {
      const written = new Set((receipt?.changes ?? []).map(change => change.path));
      const seen = (receipt?.viewed ?? []).filter(picture => isImage(picture.path) && !written.has(picture.path));
      if (!seen.length) return null;
      return <div className="sp-changed-files" aria-label="Pictures">{Array.from(new Map(seen.map(picture => [picture.path, picture])).values()).map(picture =>
        <div className="sp-artifact-chip" key={picture.path}><button type="button" className="sp-review-file" aria-label={`Preview ${picture.path}`} onClick={() => onReviewFile({ kind: "file", path: picture.path, root: run.workspace, runId: run.id, sha256: picture.sha256 })}><span aria-hidden="true">▣</span><span>{picture.path}</span><small>Preview</small></button><OpenFileButton target={{ kind: "file", path: picture.path, root: run.workspace, runId: run.id }} /></div>
      )}</div>;
    })()}
    {notice && <div className="sp-run-outcome" data-tone={notice.tone} role="status"><span className="sp-outcome-icon" aria-hidden="true">{notice.tone === "error" ? "!" : notice.tone === "warning" ? "ⓘ" : "○"}</span><span><strong>{notice.title}</strong><span> · {notice.message}</span></span><button type="button" onClick={() => setOpen(value => !value)}>{open ? "Hide details" : "View details"}</button>{continueButton}</div>}
    {!notice && continueButton}
    {run && (/Workspace busy:/.test(run.error || error || "") || receipt?.failures?.some(failure => failure.class === "workspace_busy"))
      && <WorkspaceBlockers runId={run.id} onOpenConversation={onOpenConversation} />}
    {run && run.status !== "running" && <MemoryActivity key={run.id} runId={run.id} />}
    <details className="sp-receipt" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Run details{steps > 0 && ` · ${steps} step${steps === 1 ? "" : "s"}`}{review && <span className="sp-review-note" data-tone={review.tone}>{review.label}</span>}</summary>
      {/* A closed native details hides its children but still mounts them. Long
          runs can contain thousands of tool/verification rows; build those only
          while expanded and release them again on collapse. The run record stays
          intact, and notices/artifacts above remain available without expanding. */}
      {open && <>
      {/* Why the badge says what it says, in the open details rather than in a tooltip nobody can keep on screen. It
          is the first thing under the summary because the badge is what made somebody open this. */}
      {review && <p className="sp-review-reason" data-tone={review.tone}>{review.detail}</p>}
      {stages.length > 0 && <ol className="sp-run-steps" aria-label="Tool history">{stages.map(stage => <li key={stage.id} data-state={stage.state}><span aria-hidden="true">{stage.state === "active" ? "◌" : stage.state === "queued" ? "○" : stage.state === "done" ? "✓" : stage.state === "unverified" ? "?" : "!"}</span><div><strong>{stage.label}</strong><small>{stage.state === "queued" ? "Queued · waiting for the preceding step" : stage.detail || (stage.state === "active" ? "Working…" : stage.state === "done" ? "Completed" : stage.state)}</small><StageAttachments attachments={stage.attachments} /></div></li>)}</ol>}
      {run && <WorkerResults run={run} onOpenConversation={onOpenConversation} />}
      {run && <TaskOversight run={run} initialUsage={receipt?.jevUsage} />}
      {run && run.status !== "running" && <ExportObsidianButton kind="report" runId={run.id} label="Export report to Obsidian" />}
      {(run?.error || error) && !isReviewReason(run?.error || error, receipt?.semanticReview) && notice?.message !== (run?.error || error) && <p className="sp-run-error-detail"><strong>Technical detail:</strong> {run?.error || error}</p>}
      {stats && <p className="sp-stats">{stats.model} on {stats.endpoint} · {stats.completionTokens} tokens{stats.estimated && " (estimated)"}{generation !== null
        ? <> · <span>{generation} tok/s generation</span> · <span>{stats.tokensPerSecond} tok/s overall</span></>
        : ` · ${stats.tokensPerSecond} tok/s`} · {(stats.ms / 1000).toFixed(1)}s</p>}
      {receipt && <><p>{codingWorkers.length
        ? <>{receipt.changes.length} main-bot changes · {workerChanges} recorded worker change{workerChanges === 1 ? "" : "s"}{unknownWorkerChanges && " · some worker records unavailable"}</>
        : <>{receipt.changes.length} file changes</>} · {verification?.results.length ? `${verification.results.filter(result => result.passed).length}/${verification.results.length} checks passed` : "No acceptance checks run"}{coverage && !coverage.complete && " · Requirement coverage incomplete"}</p>
    {receipt.task && <small>Recorded task {receipt.task.taskId} · attempt {receipt.task.attempt} · criteria version {receipt.task.contractVersion}</small>}
    {receipt.operations?.some(operation => ["executing", "outcome_unknown"].includes(operation.state)) && run && <ReleaseWorkspace runId={run.id} />}
    {contract && <div className="sp-receipt-contract">
      <strong>{contract.objective}</strong>
      <p>Requirements, as the agent recorded them:</p>
      <ul>{contract.requirements.map(requirement => <li key={requirement.id}>{requirement.text}</li>)}</ul>
      {contract.checks.some(check => check.state === "superseded") && <p>Replaced checks: {contract.checks.filter(check => check.replaces)
        .map(check => `${check.id} replaced ${check.replaces}: ${check.reason ?? ""}`).join("; ")}</p>}
      {/* The kind says how a requirement is proven. A corrected one is shown with the kind it had and the agent's reason. */}
      {correctedKinds(contract.requirements).length > 0 && <p>Corrected requirement kinds: {correctedKinds(contract.requirements)
        .map(item => `${item.requirement} from ${item.from} to ${item.to}: ${item.reason}`).join("; ")}</p>}
    </div>}
    {receipt.changes.length > 0 && <ul>{receipt.changes.map((change, index) => <li key={index}><code>{change.path}</code> · SHA-256 {change.sha256.slice(0, 12)}</li>)}</ul>}
    {/* Receipts written before lib/storage/receipts.ts skipped a failed call's error row hold entries without a command. */}
    {commands.length > 0 && <ul>{commands.map((command, index) => <li key={index}><code>{command.command.slice(0, 300)}</code> · {command.background ? "ran in the background" : `exit ${command.exitCode ?? "unknown"}`}{command.timedOut ? " · timed out" : ""}{command.cancelled ? " · cancelled" : ""}</li>)}</ul>}
    {evidenceScope && <p className="sp-modal-note" aria-label="Verification scope">{evidenceScope.detail}</p>}
    {verification && <ul>{verification.results.map((result, index) => <li key={index}>{result.passed ? "✓" : "✗"} {result.check.description}: {result.detail}</li>)}</ul>}
    {coverage && <details className="sp-verification-notes" open={!coverage.complete}>
      <summary>Requirement checks · {coveredRequirements}/{coverage.requirements.length}</summary>
      <ul>{coverage.requirements.map(requirement => <li key={requirement.id}>
        {requirement.state === "covered" ? "✓" : requirement.state === "failed" ? "✗" : "?"} {requirement.text}: {requirement.detail}
      </li>)}</ul>
    </details>}
    {!!verification?.projectChecks?.notes.length && <div className="sp-verification-notes"><strong>Verification limits</strong><ul>{verification.projectChecks.notes.map((note, index) => <li key={index}>{note}</li>)}</ul></div>}
    {receipt.semanticReview && <div className="sp-jev-review">
      <strong>{review?.label}</strong><p>{review?.detail}</p>
      {(receipt.semanticReview.status === "unavailable" || receipt.semanticReview.status === "concern") && review?.detail !== receipt.semanticReview.detail && <p>{receipt.semanticReview.detail}</p>}
      {receipt.semanticReview.advisory && <p className="sp-modal-note">{receipt.semanticReview.advisory}</p>}
      <ul className="sp-jev-criteria" aria-label="Jev decisions">{reviewRows(receipt.semanticReview).filter(row => !researchIds.has(row.id)).map(row => <li key={row.id} data-tone={row.tone}><span aria-hidden="true">{row.tone === "ok" ? "✓" : row.tone === "flag" ? "!" : row.tone === "unclear" ? "?" : "○"}</span><span>{row.label}: <strong>{row.decision}</strong> <small>{row.figure}</small></span></li>)}</ul>
      <ResearchChecksView review={receipt.semanticReview} />
      {reviewGapNotes(receipt.semanticReview).length > 0 && <p className="sp-modal-note">Review inputs: {reviewGapNotes(receipt.semanticReview).join(" · ")}.</p>}
      <p className="sp-modal-note">Decisions apply Jev's thresholds to the criteria above; they are not the probability that the answer is true.</p>
      {receipt.semanticReview.evidenceBytes && <p>General review tool text: {receipt.semanticReview.evidenceBytes.supplied.toLocaleString()} / {receipt.semanticReview.evidenceBytes.original.toLocaleString()} bytes{receipt.semanticReview.evidenceBytes.omittedTools > 0 ? ` · ${receipt.semanticReview.evidenceBytes.omittedTools} earlier tools omitted` : ""}.{receipt.semanticReview.researchChecks && " The paired source passages are listed separately above."}</p>}
      <small>{receipt.semanticReview.model} · {receipt.semanticReview.ms} ms · inputs {receipt.semanticReview.coverage}</small>
    </div>}
    {sources.length > 0 && <ul>{sources.map((source, index) => <li key={index}><a href={source.url} target="_blank" rel="noreferrer">{source.title && !/^\d+$/.test(source.title.trim()) ? source.title : source.url.replace(/^https?:\/\//, "")}</a></li>)}</ul>}
    {receipt.failures.length > 0 && <p>{receipt.failures.length} failed or interrupted actions are retained in the record.</p>}
    <a href={`/api/runs/${encodeURIComponent(run!.id)}/receipt`} download>Download diagnostic run record</a>
      </>}
      <div className="sp-receipt-footer"><button type="button" className="sp-receipt-collapse" onClick={event => {
        const details = event.currentTarget.closest("details");
        const summary = details?.querySelector<HTMLElement>(":scope > summary");
        // Close this receipt before moving focus, so the long hidden content cannot
        // leave a keyboard user at the old bottom or collapse a neighbouring run.
        if (details) details.open = false;
        setOpen(false);
        summary?.focus({ preventScroll: true });
        summary?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }}>Collapse run details</button></div>
      </>}
    </details>
  </div>;
});
