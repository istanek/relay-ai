"use client";
import { useCallback, useEffect, useState } from "react";
import { actionFailure, decisionRow, type DecisionAction, type DecisionRead } from "@/lib/client/decisionModelRow";

/**
 * Run and Stop on a decision model's row in Local models. Such a model does not chat: the app runs it beside the chat
 * model, in a process of its own, for Jev (lib/review/jevLocalServer.ts). The row asks for that server's state by
 * itself every few seconds while it is shown, so the page keeps no state for it. What it shows for that state, and
 * what it keeps of an action that failed, is decided in lib/client/decisionModelRow.ts.
 *
 * A Stop waits until the server's process has ended, which can take seconds, and fails when it has not: the row then
 * shows the model as running again, with the reason and Stop to press once more. That reason, like every reason of a
 * failed start or stop, is in the state the row reads, and is gone from it when it no longer holds.
 */
export default function DecisionModelControl({ file, name }: { file: string; name: string }) {
  const [decision, setDecision] = useState<DecisionRead | null>(null), [busy, setBusy] = useState<DecisionAction | "">("");
  const [failure, setFailure] = useState("");
  const read = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await (await fetch("/api/local-models?decision=1", { cache: "no-store", signal })).json();
      // A state that was read ends what the row kept of an action that got no answer.
      if (data.decision) { setDecision(data.decision); setFailure(""); }
    } catch { /* The next read tells. */ }
  }, []);
  useEffect(() => {
    const controller = new AbortController(), timer = setInterval(() => void read(controller.signal), 4000);
    void read(controller.signal);
    return () => { controller.abort(); clearInterval(timer); };
  }, [read]);
  const act = async (action: DecisionAction) => {
    setBusy(action); setFailure("");
    try {
      const response = await fetch("/api/local-models", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "decision_start" ? { action, file } : { action }) });
      const data = await response.json();
      if (data.decision) setDecision(data.decision);
      setFailure(actionFailure(action, { ok: response.ok, error: data.error, decision: data.decision }));
    } catch { setFailure(actionFailure(action, null)); }
    finally { setBusy(""); }
  };
  const { control, problem } = decisionRow(file, decision, busy, failure);
  return <span className="sp-lm-decision">
    {control === "stopping" ? <button type="button" disabled>Stopping…</button>
      : control === "starting" ? <button type="button" disabled>Starting…</button>
      : control === "running" ? <><span className="sp-lm-chip is-running">Running for Jev</span>
        <button type="button" aria-label={`Stop ${name}`} onClick={() => void act("decision_stop")}>Stop</button></>
      : <button type="button" aria-label={`Run ${name} for Jev`} onClick={() => void act("decision_start")}>Run</button>}
    {problem && <small className="sp-lm-reason" role="alert">{problem}</small>}
  </span>;
}
