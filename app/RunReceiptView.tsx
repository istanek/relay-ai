"use client";
import WorkerResults from "./WorkerResults";
import { correctedKinds, lateContractNote, readContract, readContractStatus } from "@/lib/harness/contract";
import TaskOversight from "./TaskOversight";
import StageAttachments from "./StageAttachments";
import ReleaseWorkspace from "./ReleaseWorkspace";
import WorkspaceBlockers from "./WorkspaceBlockers";
import ResearchChecksView, { claimSummary, sourceCheckIds, sourceUrl } from "./ResearchChecksView";
import { memo, useMemo, useRef, useState } from "react";
import { ExportObsidianButton } from "./ObsidianSettings";
import type { AgentRun, Attachment, RunReceipt, RunStats, ToolStageState } from "@/lib/types";
import type { ReviewFile } from "./CodeReview";
import { isMarkdown, isImage, isPdf, isHtml, OpenFileButton } from "./ArtifactPreview";
import { artifactFromRun, declaredArtifactsFromRun, recordedOpenPaths, websiteArtifactsFromRun } from "@/lib/client/chatTurns";
import { verificationScope } from "@/lib/review/verificationScope";
type Stage = { id: string; label: string; detail?: string; state: ToolStageState; attachments?: Attachment[] };
import { continuationBrief, isReviewReason, reviewGapNotes, reviewRows, receiptReviewSummary, runNotice } from "@/lib/review/reviewPresentation";

import { ICONS } from "@/lib/client/icons";
import MemoryActivity from "./MemoryActivity";
const NO_STAGES: Stage[] = [];

type ReviewAction = (target: ReviewFile) => void;

/** `recorded`: Open is held to the bytes the run recorded (recordedOpenPaths); every other row opens the file as it is now. */
function fileRow(target: ReviewFile, open: ReviewAction | undefined, type: string, website = false, recorded = false) {
  const action = isPdf(target.path) ? "PDF details" : isMarkdown(target.path) || isImage(target.path) ? "Preview"
    : isHtml(target.path) ? "Source" : target.view === "changes" ? "Changes" : "Review";
  const icon = isImage(target.path) ? ICONS.photo : website ? ICONS.globe : ICONS.docs;
  return <div key={target.path} className="sp-result-file">
    <svg aria-hidden="true" viewBox="0 0 24 24"><path d={icon} /></svg>
    <div><small>{type}</small><strong>{target.path}</strong></div>
    {open && <button type="button" aria-label={`${type === "Reference" ? "Preview" : "Review"} ${target.path}`}
      onClick={() => open(target)}>{action}</button>}
    <OpenFileButton target={recorded ? target : { ...target, sha256: undefined }} label={website ? "Open website ↗" : "Open ↗"} />
  </div>;
}

const pathKey = (path: string) => path.replaceAll("\\", "/");

/** Keep evidence captured or looked at during the run distinct from the outputs it delivered. */
function RunFiles({ run, receipt, open }: { run: AgentRun; receipt: RunReceipt; open?: ReviewAction }) {
  const sites = websiteArtifactsFromRun(run, receipt);
  const references = new Map<string, ReviewFile>();
  const outputs = new Map<string, ReturnType<typeof fileRow>>();
  const changes = new Map(receipt.changes.map(change => [pathKey(change.path), change]));
  const browser = new Set(receipt.artifacts?.filter(item => item.producer === "browser").map(item => pathKey(item.path)));
  const recorded = recordedOpenPaths(run, receipt);
  for (const file of [...sites, ...declaredArtifactsFromRun(run, receipt)]) {
    const path = pathKey(file.path);
    if (outputs.has(path)) continue;
    const website = sites.includes(file), change = changes.get(path);
    // Keep a diff only for the same version. A later command may have replaced the file.
    const changeId = change?.sha256 === file.sha256 ? change?.changeId : undefined;
    const preview = website || isMarkdown(path) || isImage(path) || isPdf(path);
    const target: ReviewFile = { ...file, changeId, view: preview || !changeId ? "current" : "changes" };
    if (!website && (browser.has(path) || change?.operation === "browser")) references.set(path, target);
    else outputs.set(path, fileRow(target, open, website ? "Website" : "Output", website, recorded.has(path)));
  }
  for (const [path, change] of changes) {
    if (outputs.has(path) || references.has(path)) continue;
    const preview = isMarkdown(path) || isImage(path) || isPdf(path);
    const target: ReviewFile = { kind: "file", path: change.path, root: run.workspace, runId: run.id,
      sha256: change.sha256, changeId: change.changeId, view: preview || !change.changeId ? "current" : "changes" };
    if (change.operation === "browser") references.set(path, target);
    else outputs.set(path, fileRow(target, open, "Changed file"));
  }
  for (const item of receipt.viewed ?? []) {
    const path = pathKey(item.path);
    if (isImage(path) && !outputs.has(path) && !references.has(path)) {
      references.set(path, { kind: "file", path, root: run.workspace, runId: run.id, sha256: item.sha256 });
    }
  }
  const primary = sites[0] ?? (outputs.size > 1 ? artifactFromRun(run) : null);
  const path = primary?.kind === "file" ? pathKey(primary.path) : "";
  const lead = outputs.get(path) ?? outputs.values().next().value;
  const remaining = [...outputs.values()].filter(row => row !== lead);
  if (!lead && !references.size) return null;
  return <div className="sp-result-files">
    {lead}
    {!!remaining.length && <details>
      <summary>{remaining.length} more {remaining.length === 1 ? "file" : "files"}</summary>
      {remaining}
    </details>}
    {!!references.size && <details>
      <summary>Reference material · {references.size}</summary>
      {Array.from(references, ([path, file]) => fileRow(file, open, "Reference", false, recorded.has(path)))}
    </details>}
  </div>;
}

type Evidence = "checks" | "claims" | "conflicts" | "sources" | "unresolved";
function EvidenceLinks({ receipt, sources, show }: {
  receipt: RunReceipt; sources: number; show: (topic: Evidence) => void;
}) {
  const results = receipt.verification?.results ?? [];
  const claims = receipt.semanticReview && claimSummary(receipt.semanticReview);
  const passed = results.filter(result => result.passed).length;
  const pending = receipt.operations?.some(op => op.state === "remote_outcome_unknown" || op.state === "outcome_unknown");
  if (!results.length && !sources && !claims?.claims && !claims?.unresolved) return null;
  return <div className="sp-evidence-links" role="group" aria-label="Evidence for this answer">
    {!!results.length && <button type="button" data-concern={passed < results.length} onClick={() => show("checks")}>
      {passed}/{results.length} checks passed
    </button>}
    {pending && results.length > 0 && passed === results.length && <span>These checks cover the outputs. An action still needs review.</span>}
    {!!sources && <button type="button" onClick={() => show("sources")}>{sources} {sources === 1 ? "source" : "sources"}</button>}
    {!!claims?.claims && <button type="button" onClick={() => show("claims")}>Source checks</button>}
    {!!claims?.conflicts && <button type="button" data-concern onClick={() => show("conflicts")}>
      {claims.conflicts} {claims.conflicts === 1 ? "contradiction" : "contradictions"}
    </button>}
    {!!claims?.unresolved && <button type="button" data-concern onClick={() => show("unresolved")}>
      {claims.unresolved} {claims.unresolved === 1 ? "claim" : "claims"} unresolved
    </button>}
  </div>;
}

/** Memoised with ChatTurn: a long chat renders its receipts again only when that turn changes. */
export default memo(function RunReceiptView({ run, stats, error, steps, stages = NO_STAGES, onContinue, onReviewFile, onOpenConversation }: { run?: AgentRun; stats?: RunStats | null; error?: string | null; steps: number; stages?: Stage[]; onContinue?: (brief?: string) => void; onReviewFile?: (target: ReviewFile) => void; onOpenConversation?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const receipt = useMemo(() => {
    try { return JSON.parse(run?.receipt || "null") as RunReceipt | null; } catch { return null; /* Retain the outcome even without a valid receipt. */ }
  }, [run?.receipt]);
  const record = useRef<HTMLDetailsElement>(null);
  const show = (topic: Evidence) => {
    setOpen(true);
    requestAnimationFrame(() => {
      const area = topic === "conflicts" || topic === "unresolved" ? "claims" : topic;
      const section = record.current?.querySelector<HTMLElement>(`[data-proof="${area}"]`);
      if (!section) return;
      if (section?.matches("details")) section.setAttribute("open", "");
      const focus = topic === "conflicts" ? '[data-decision="contradicted"]'
        : topic === "unresolved" ? '[data-decision]:not([data-decision="supported"], [data-decision="contradicted"])'
        : topic === "checks" ? '[data-failed="true"]' : "summary";
      const destination = section.querySelector<HTMLElement>(focus) ?? section.querySelector<HTMLElement>("summary") ?? section;
      destination.focus({ preventScroll: true });
      destination.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  };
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
    {run && receipt && <RunFiles run={run} receipt={receipt} open={onReviewFile} />}
    {receipt && <EvidenceLinks receipt={receipt} sources={sources.length} show={show} />}
    {notice && <div className="sp-run-outcome" data-tone={notice.tone} role="status">
      <div>
        <strong>{notice.title}</strong>
        <p>{notice.message}</p>
        {continueButton && <small>{brief ? "Continue asks the agent to address the review using the saved task."
          : "Continue asks the agent to resume from the saved work."}</small>}
      </div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Hide details" : "View details"}</button>
      {continueButton}
    </div>}
    {!notice && continueButton}
    {run && (/Workspace busy:/.test(run.error || error || "") || receipt?.failures?.some(failure => failure.class === "workspace_busy"))
      && <WorkspaceBlockers runId={run.id} onOpenConversation={onOpenConversation} />}
    {run && run.status !== "running" && <MemoryActivity key={run.id} runId={run.id} />}
    <details ref={record} className="sp-receipt" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Run details{run?.status === "running" && steps > 0 && ` · ${steps} step${steps === 1 ? "" : "s"}`}{review && <span className="sp-review-note" data-tone={review.tone}>{review.label}</span>}</summary>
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
      {lateContractNote(contract.afterActions) && <p>{lateContractNote(contract.afterActions)}</p>}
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
    {!!verification?.results.length && <section data-proof="checks" aria-label="Recorded checks" tabIndex={-1}>
      <strong>Verification · {new Date(verification.checkedAt).toLocaleString()}</strong>
      <ul>{verification.results.map((result, index) => <li key={index} data-failed={!result.passed} tabIndex={-1}>
        {result.passed ? "Passed" : "Failed"} · {result.check.description} — {result.detail}
      </li>)}</ul>
    </section>}
    {coverage && <details className="sp-verification-notes" open={!coverage.complete}>
      <summary>Requirement checks · {coveredRequirements}/{coverage.requirements.length}</summary>
      {!!coverage.deferredUnreal?.length && <p>Unreal walkthrough deferred by the user. No game verification for {coverage.deferredUnreal.join(", ")}.</p>}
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
    {sources.length > 0 && <section data-proof="sources" aria-label="Sources" tabIndex={-1}>
      <strong>Sources</strong>
      <ul>{sources.map((source, index) => {
        const url = sourceUrl(source.url);
        const label = source.title && !/^\d+$/.test(source.title.trim()) ? source.title : url?.replace(/^https?:\/\//, "");
        return <li key={index}>{url ? <a href={url} target="_blank" rel="noreferrer">{label}</a> : "Source link unavailable"}</li>;
      })}</ul>
    </section>}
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
