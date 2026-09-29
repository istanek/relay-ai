"use client";
import { useEffect, useState, type ReactNode } from "react";
import { describeLocalWindow, WINDOW_LIMIT_LABEL, type LocalWindowFacts, type WindowLimit } from "@/lib/localWindow";

const tokens = (value: number) => value.toLocaleString("en-US");
const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const joined = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0] ?? "";

/** What sets and limits the local server window, one row per input; the rows that limit it are marked. */
export function LocalWindowLimits({ facts, settingLabel = "This setting" }: { facts: LocalWindowFacts; settingLabel?: string }) {
  const view = describeLocalWindow(facts);
  const row = (limit: WindowLimit | null, label: string, value: ReactNode, warning = false) => {
    const limiting = Boolean(limit && view.limits.includes(limit));
    return <div className={limiting ? "is-limit" : warning ? "is-warning" : undefined}><dt>{label}{limiting ? <em>limits</em> : null}</dt><dd>{value}</dd></div>;
  };
  const memory = !facts.memory || view.memoryBytes === null ? (facts.model ? "not available for this model or runtime" : "no model loaded yet")
    : `about ${gib(view.memoryBytes)} at ${tokens(view.launch.tokens)} tokens, ${view.memoryAbove ? "above" : "within"} the ${gib(facts.memory.budget)} planning budget`
      + (view.memoryFit !== null && (view.memoryAbove || view.memoryFit > view.launch.tokens) ? ` · up to about ${tokens(view.memoryFit)} tokens fit` : "");
  return <dl className="sp-window-limits" aria-label="Local server window">
    {row(null, "Agent uses", <>{tokens(view.window)} tokens<small> · limited by {joined(view.limits.map(limit => WINDOW_LIMIT_LABEL[limit]))}</small></>)}
    {row(null, "Server starts with", <>{tokens(view.launch.tokens)} tokens{view.reloadNeeded && view.running !== null ? <small> · running with {tokens(view.running)} until the model is loaded again</small> : null}</>)}
    {row("trained", "Trained context", facts.trained ? <>{tokens(facts.trained)}{facts.model ? <small> · {facts.model}</small> : null}</> : facts.model ? <>unknown<small> · {facts.model}</small></> : "no model loaded yet")}
    {row("setting", settingLabel, facts.setting ? tokens(facts.setting) : "empty")}
    {facts.legacy !== null && row("legacy", "LLAMA_MAX_CTX", <>{tokens(facts.legacy)}{facts.setting ? <small> · not used: the connection&apos;s window applies</small> : null}</>)}
    {row("agent", "Agent setting", tokens(facts.agent))}
    {row("server", "Server reports", facts.reported ? <>{tokens(facts.reported)} per slot{facts.slots ? <small> · {facts.slots} slots share it</small> : null}</>
      : facts.launched ? "no window reported" : "no server started by this app")}
    {row(null, "Memory estimate", memory, view.memoryAbove)}
    {facts.kind && row(null, "Prompt checkpoints", facts.checkpointMinStep ? `every ${tokens(facts.checkpointMinStep)} tokens (${facts.kind} model)`
      : facts.launched ? `llama-server default (${facts.kind} model)` : `chosen when the model loads (${facts.kind} model)`)}
  </dl>;
}

type LocalConnection = { contextTokens: number | null; contextFrom?: "LLAMA_MAX_CTX" };
/**
 * Under the local connection's window field: the facts are read once, the draft field and the
 * Agent setting come from the unsaved editor. Saving stores the field's value on the connection
 * and removes LLAMA_MAX_CTX, so the rows show that result.
 */
export function LocalWindowNote({ connection, agent }: { connection: LocalConnection; agent: number }) {
  const [facts, setFacts] = useState<LocalWindowFacts | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/local-models?window=1", { cache: "no-store", signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not read the local server window.");
      setFacts(data.window);
    }).catch(caught => { if (!controller.signal.aborted) setError((caught as Error).message); });
    return () => controller.abort();
  }, []);
  return <div className="sp-local-window">
    <p className="sp-modal-note">Sets the window llama-server starts with, never more than the model was trained for. Empty follows Agent &gt; Context window. Load the model again (Reload in Local models) to apply a change.</p>
    {connection.contextFrom === "LLAMA_MAX_CTX" && <p className="sp-modal-note" role="note">This value comes from LLAMA_MAX_CTX in config.env. Saving settings keeps it here and removes LLAMA_MAX_CTX.</p>}
    {facts && facts.legacy !== null && !connection.contextFrom && <p className="sp-modal-note" role="note">This field decides the window; saving settings removes LLAMA_MAX_CTX ({tokens(facts.legacy)}) from config.env.</p>}
    {error && <p className="sp-modal-note" role="alert">{error}</p>}
    {facts && <LocalWindowLimits facts={{ ...facts, setting: connection.contextTokens, legacy: null, agent }} />}
  </div>;
}
