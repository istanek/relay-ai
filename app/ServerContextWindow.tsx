"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { ConnectionSettings } from "@/lib/types";
import { describeLocalWindow, WINDOW_LIMIT_LABEL, type LocalWindowFacts } from "@/lib/localWindow";
import { contextLabel, presets } from "./ContextSelect";
import { LocalWindowLimits } from "./LocalWindowLimits";

export type LocalConnection = ConnectionSettings["endpoints"][number];
/** window is null when the save succeeded but its facts could not be read back. */
export type WindowSaved = { connection: LocalConnection; window: LocalWindowFacts | null };
const tokens = (value: number) => value.toLocaleString("en-US");
/** As long as Save settings waits for window saves: one that never answers must not hold every later change. */
const SAVE_TIMEOUT_MS = 15000;

async function saveWindow(contextTokens: number | null): Promise<WindowSaved> {
  let response: Response;
  try {
    response = await fetch("/api/local-models/window", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contextTokens }), signal: AbortSignal.timeout(SAVE_TIMEOUT_MS) });
  } catch (caught) {
    throw new Error((caught as Error).name === "TimeoutError" ? "The app did not confirm the server context window within 15 seconds. It may still have been saved: check the window before changing it again."
      : "Could not reach the app to save the server context window.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.connection) throw new Error(data.error || "Could not save the server context window.");
  return data;
}
/** Every window save in this page, in order, whichever control started it. */
let queue: Promise<void> = Promise.resolve();
/** Save settings waits for this, so a window saved a moment earlier is not written back from an older draft. */
export const windowSavesSettled = () => queue;

/**
 * One line: the window the server starts (or runs) with, what sets it, and the other bounds. The full table is LocalWindowLimits.
 * next: no model runs or loads, so the line is about the next Load.
 */
export function windowSummary(facts: LocalWindowFacts, next = false): { text: string; warn: boolean; reload: boolean } {
  const view = describeLocalWindow(facts), parts: string[] = [];
  // Like with like, as the table: the --ctx-size the server was started with, never n_ctx per slot, against the next launch's.
  const shown = facts.launched ?? view.launch.tokens;
  parts.push(view.reloadNeeded ? `Running with ${tokens(shown)} · Reload to start with ${tokens(view.launch.tokens)}`
    : `${view.running !== null ? "Runs" : next ? "The next Load starts" : "Starts"} with ${tokens(view.launch.tokens)} tokens, set by ${WINDOW_LIMIT_LABEL[view.launch.limit]}`);
  if (facts.trained && view.launch.limit !== "trained") parts.push(`model maximum ${tokens(facts.trained)}`);
  // memoryFit 0: not even 1,024 tokens of cache fit beside the model, which may or may not fit on its own.
  if (view.memoryFit === 0) parts.push(view.memoryFull ? "the model alone is above the memory budget" : "memory leaves almost nothing for the context");
  else if (view.memoryFit !== null) parts.push(`memory fits about ${tokens(view.memoryFit)}`);
  else if (facts.model && !facts.memory) parts.push("memory not estimated for this model");
  // Slots without a unified cache split the window: each request gets its share.
  if (view.window !== shown) parts.push(`the agent uses ${tokens(view.window)}${view.splitSlots ? `, split across ${facts.slots} slots` : ""}`);
  return { text: parts.join(" · "), warn: view.memoryAbove || view.memoryFull, reload: view.reloadNeeded };
}

/**
 * The local llama.cpp connection's Server context window: one control with one save model. It saves
 * as soon as it changes, on the running-model card and on the Local · llama.cpp connection card, and
 * never waits in the Connections draft (the parent merges the saved connection into it).
 */
export default function ServerContextWindow({ value, agent, facts, idle = false, disabledReason = "", describedBy, creates = false, layout = "field", onSaved, onFailed }: {
  /** The saved window as the field shows it (LLAMA_MAX_CTX while the connection holds none); null follows the Agent setting. */
  value: number | null; agent: number | null;
  /** With facts the options name the model's maximum and the memory estimate, and the inline layout explains the bounds. */
  facts?: LocalWindowFacts | null; disabledReason?: string;
  /** No model runs or loads: the inline summary says what the next Load starts with. */
  idle?: boolean;
  /** The inline layout leaves disabledReason to its card, which shows it once for all its controls and passes its id here. */
  describedBy?: string;
  /** No Local · llama.cpp connection exists yet: saving adds it, as the first Load would. */
  creates?: boolean;
  layout?: "field" | "inline";
  onSaved: (saved: WindowSaved) => void;
  /** A save failed or was not confirmed in time: what is saved may differ from what this control shows. */
  onFailed?: () => void;
}) {
  const [pending, setPending] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState(""), [saved, setSaved] = useState(false), [open, setOpen] = useState(false);
  const latest = useRef(0), callback = useRef(onSaved), failed = useRef(onFailed), mounted = useRef(true), tableId = useId(), noteId = useId();
  useEffect(() => { callback.current = onSaved; failed.current = onFailed; }, [onSaved, onFailed]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const shown = pending === undefined ? value : pending;
  const change = (next: number | null) => {
    const sequence = ++latest.current;
    // A changed window shows what limits it until the user hides the table again.
    setPending(next); setError(""); setSaved(false); if (layout === "inline") setOpen(true);
    // One save at a time, in order; a choice replaced before it was sent is skipped.
    queue = queue.then(async () => {
      if (sequence !== latest.current) return;
      try {
        const result = await saveWindow(next);
        // Reported even after this control unmounted (another Settings section opened): the draft must still learn it.
        callback.current(result);
        if (mounted.current && sequence === latest.current) setSaved(true);
      } catch (caught) {
        if (mounted.current && sequence === latest.current) setError((caught as Error).message);
        failed.current?.();
      } finally { if (mounted.current && sequence === latest.current) setPending(undefined); }
    });
  };
  const effective = facts && (pending === undefined ? facts : { ...facts, setting: pending, legacy: null });
  const memoryFit = effective ? describeLocalWindow(effective).memoryFit : null;
  const option = (tokensValue: number) => {
    const notes: string[] = [], trained = facts?.trained ?? null, starts = trained ? Math.min(tokensValue, trained) : tokensValue;
    if (trained && tokensValue === trained) notes.push("model maximum");
    else if (trained && tokensValue > trained) notes.push(`model stops at ${contextLabel(trained)}`);
    if (memoryFit !== null && starts > memoryFit) notes.push("may not fit in memory");
    return [contextLabel(tokensValue), ...notes].join(" · ");
  };
  // While it shows, the note that a change adds the connection is read with the control, after any blocking reason.
  const creating = creates && pending === undefined && !saved;
  const select = <select aria-label="Server context window" value={shown ?? ""} disabled={Boolean(disabledReason)} title={disabledReason || undefined}
    aria-describedby={[describedBy, creating && noteId].filter(Boolean).join(" ") || undefined}
    aria-busy={pending !== undefined} onChange={event => change(event.target.value ? Number(event.target.value) : null)}>
    <option value="">{agent ? `Agent setting (${contextLabel(agent)})` : "Use Agent setting"}</option>
    {shown && !presets.includes(shown) && <option value={shown}>{contextLabel(shown)} (saved)</option>}
    {presets.map(item => <option key={item} value={item}>{facts ? option(item) : contextLabel(item)}</option>)}
  </select>;
  const state = pending !== undefined ? <span className="sp-lm-window-state" role="status">Saving…</span>
    : saved ? <span className="sp-lm-window-state" role="status">Saved · used the next time a model loads</span>
    : creating ? <span className="sp-lm-window-state" id={noteId}>Changing it adds the Local · llama.cpp connection, which the first Load adds anyway.</span> : null;
  if (layout === "field") return <div className="sp-lm-window-field">
    <label className="sp-agent-field"><span>Server context window</span>{select}</label>
    {/* At rest, LocalWindowNote right below says that a change saves at once; this line shows a save or why the field waits. */}
    {(state || disabledReason) && <small>{state ?? disabledReason}</small>}
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}
  </div>;
  const summary = effective ? windowSummary(effective, idle) : null;
  return <div className="sp-lm-window">
    <label className="sp-lm-window-control"><span>Server context window</span>{select}</label>
    <p className={summary?.warn ? "sp-lm-window-summary is-warning" : "sp-lm-window-summary"}>
      {summary ? summary.text : "Checking what limits the window…"}
      {facts && <> <button type="button" className="sp-lm-link" aria-expanded={open} aria-controls={tableId} onClick={() => setOpen(value => !value)}>{open ? "Hide limits" : "What limits it"}</button></>}
    </p>
    {state}
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}
    {facts && <div id={tableId} className="sp-lm-window-limits" hidden={!open}><LocalWindowLimits facts={effective!} settingLabel="Server context window" /></div>}
  </div>;
}
