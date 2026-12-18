"use client";
import { useCallback, useEffect, useState } from "react";

type Decision = { running: boolean; starting: boolean; file: string | null; error: string | null };

/**
 * Run and Stop on a decision model's row in Local models. Such a model does not chat: the app runs it beside the chat
 * model, in a process of its own, for Jev (lib/review/jevLocalServer.ts). The row asks for that server's state by
 * itself every few seconds while it is shown, so the page keeps no state for it.
 */
export default function DecisionModelControl({ file, name }: { file: string; name: string }) {
  const [decision, setDecision] = useState<Decision | null>(null), [busy, setBusy] = useState(false), [failure, setFailure] = useState("");
  const read = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await (await fetch("/api/local-models?decision=1", { cache: "no-store", signal })).json();
      if (data.decision) setDecision(data.decision);
    } catch { /* The next read tells. */ }
  }, []);
  useEffect(() => {
    const controller = new AbortController(), timer = setInterval(() => void read(controller.signal), 4000);
    void read(controller.signal);
    return () => { controller.abort(); clearInterval(timer); };
  }, [read]);
  const act = async (action: "decision_start" | "decision_stop") => {
    setBusy(true); setFailure("");
    try {
      const response = await fetch("/api/local-models", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "decision_start" ? { action, file } : { action }) });
      const data = await response.json();
      if (data.decision) setDecision(data.decision);
      if (!response.ok) setFailure(data.error || "The decision model could not be started.");
    } catch { setFailure("The decision model could not be reached."); }
    finally { setBusy(false); }
  };
  const mine = decision?.file === file, starting = busy || (mine && decision?.starting);
  const problem = failure || (mine && !decision?.running ? decision?.error : "");
  return <span className="sp-lm-decision">
    {starting ? <button type="button" disabled>Starting…</button>
      : mine && decision?.running ? <><span className="sp-lm-chip is-running">Running for Jev</span>
        <button type="button" aria-label={`Stop ${name}`} onClick={() => void act("decision_stop")}>Stop</button></>
      : <button type="button" aria-label={`Run ${name} for Jev`} onClick={() => void act("decision_start")}>Run</button>}
    {problem && <small className="sp-lm-reason" role="alert">{problem}</small>}
  </span>;
}
