"use client";
import { useEffect, useRef, useState } from "react";
import type { TaskReview, TaskReviewDraft } from "@/lib/team/taskReviewTypes";

/** The parent keys this component by the entire draft: edits discard stale reviews. */
export default function TaskPromptReview({ draft, botName, disabled, onAccept }: {
  draft: TaskReviewDraft; botName: string; disabled: boolean; onAccept: (prompt: string) => void;
}) {
  const [review, setReview] = useState<TaskReview | null>(null), [error, setError] = useState("");
  const [busy, setBusy] = useState(false), active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  const cancel = () => { active.current?.abort(); active.current = null; setBusy(false); };
  const inspect = async () => {
    active.current?.abort(); const controller = new AbortController(); active.current = controller;
    setBusy(true); setReview(null); setError("");
    try {
      const response = await fetch("/api/tasks/review", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(draft), signal: controller.signal });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not review this task.");
      if (!controller.signal.aborted) setReview(data.review);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not review this task. Try again.");
    } finally { if (!controller.signal.aborted) { setBusy(false); active.current = null; } }
  };
  return <section className="sp-task-review" aria-label="Task instructions review">
    <div className="sp-task-actions"><button type="button" disabled={disabled || busy || !draft.prompt.trim() || !draft.endpoint || !draft.model.trim()} onClick={inspect}>{busy ? "Reviewing…" : `Review with ${botName}`}</button>
      {busy && <button type="button" onClick={cancel}>Cancel review</button>}</div>
    <p className="sp-modal-note">Optional clarity check with this task’s selected model. Suggestions need your approval; saving the task is a separate step.</p>
    {busy && <p role="status">Checking the instructions and schedule…</p>}
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}
    {review && <div className="sp-task-review-result" aria-live="polite">
      <strong>{review.status === "clear" ? "The bot finds this task clear" : "Suggested clarification"}</strong>
      <p className="sp-task-review-text">{review.explanation}</p>
      {!!review.questions.length && <><strong>Questions to resolve</strong><ul>{review.questions.map((question, index) => <li key={index}>{question}</li>)}</ul><p className="sp-modal-note">Add your answers to the instructions before saving.</p></>}
      {review.suggestion && <label>Suggested instructions<textarea aria-label="Suggested instructions" rows={6} readOnly value={review.suggestion} /></label>}
      <div className="sp-task-actions">{review.suggestion && <button type="button" disabled={disabled} onClick={() => onAccept(review.suggestion!)}>Use suggestion</button>}
        <button type="button" onClick={() => setReview(null)}>{review.suggestion ? "Keep original" : "Dismiss review"}</button></div>
    </div>}
  </section>;
}
