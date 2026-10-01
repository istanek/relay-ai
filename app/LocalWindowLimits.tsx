"use client";
import { useEffect, useState, type ReactNode } from "react";
import { describeLocalWindow, WINDOW_LIMIT_LABEL, type LocalWindowFacts, type WindowLimit } from "@/lib/localWindow";

const tokens = (value: number) => value.toLocaleString("en-US");
const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const bytesText = (bytes: number) => bytes >= 1024 ** 3 ? gib(bytes) : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MiB`;
const joined = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0] ?? "";

/** How often the server checkpoints the prompt, how many it keeps per slot and what they take. */
function checkpointText(facts: LocalWindowFacts): string {
  const spacing = facts.checkpointMinStep ? `every ${tokens(facts.checkpointMinStep)} tokens` : facts.launched ? "llama-server's default spacing" : "chosen when the model loads";
  const count = facts.ctxCheckpoints ? `, at most ${tokens(facts.ctxCheckpoints)} per slot` : facts.launched ? ", llama-server's default count" : "";
  // A sliding-window model's size counts every layer: an upper bound.
  const each = facts.checkpointBytes ? ` · ${facts.kind === "sliding-window" ? "up to " : ""}about ${bytesText(facts.checkpointBytes)} each`
    + (facts.ctxCheckpoints ? `, ${bytesText(facts.checkpointBytes * facts.ctxCheckpoints)} per busy slot` : "") : "";
  return `${spacing}${count}${each} (${facts.kind} model)`;
}

/** What sets and limits the local server window, one row per input; the rows that limit it are marked. */
export function LocalWindowLimits({ facts, settingLabel = "This setting" }: { facts: LocalWindowFacts; settingLabel?: string }) {
  const view = describeLocalWindow(facts);
  const row = (limit: WindowLimit | null, label: string, value: ReactNode, warning = false) => {
    const limiting = Boolean(limit && view.limits.includes(limit));
    return <div className={limiting ? "is-limit" : warning ? "is-warning" : undefined}><dt>{label}{limiting ? <em>limits</em> : null}</dt><dd>{value}</dd></div>;
  };
  // memoryFit 0: not even 1,024 tokens of cache fit beside the model.
  const fit = view.memoryFit === null ? "" : view.memoryFit === 0 ? (view.memoryFull ? " · the model alone is above it" : " · almost nothing is left for the context")
    : view.memoryAbove || view.memoryFit > view.launch.tokens ? ` · up to about ${tokens(view.memoryFit)} tokens fit` : "";
  const memory = !facts.memory || view.memoryBytes === null ? (facts.model ? "not available for this model or runtime" : "no model loaded yet")
    : `about ${gib(view.memoryBytes)} at ${tokens(view.launch.tokens)} tokens, ${view.memoryAbove || view.memoryFull ? "above" : "within"} the ${gib(facts.memory.budget)} planning budget${fit}`;
  const legacy = facts.legacy === null ? null : facts.setting === null
    ? <>{tokens(facts.legacy)}{facts.legacyRequested ? <small> · raised from {tokens(facts.legacyRequested)}, below what the agent&apos;s tools and a short reply need</small> : null}</>
    : <>{tokens(facts.legacyRequested ?? facts.legacy)}<small> · {facts.setting === (facts.legacyRequested ?? facts.legacy) ? "a copy of the connection's window for older versions of the app"
      : "not used: the connection's window applies and is copied here the next time it or the settings are saved"}</small></>;
  return <dl className="sp-window-limits" aria-label="Local server window">
    {row(null, "Agent uses", <>{tokens(view.window)} tokens<small> · limited by {joined(view.limits.map(limit => WINDOW_LIMIT_LABEL[limit]))}</small></>)}
    {row(null, "Server starts with", <>{tokens(view.launch.tokens)} tokens{view.reloadNeeded && facts.launched !== null ? <small> · running with {tokens(facts.launched)} until the model is loaded again</small> : null}</>)}
    {row("trained", "Trained context", facts.trained ? <>{tokens(facts.trained)}{facts.model ? <small> · {facts.model}</small> : null}</> : facts.model ? <>unknown<small> · {facts.model}</small></> : "no model loaded yet")}
    {row("setting", settingLabel, facts.setting ? tokens(facts.setting) : "empty")}
    {legacy && row("legacy", "LLAMA_MAX_CTX", legacy)}
    {row("agent", "Agent setting", tokens(facts.agent))}
    {/* One slot has the whole window to itself: there is nothing to share or split. */}
    {row("server", "Server reports", facts.reported ? <>{tokens(facts.reported)} per slot{facts.slots && facts.slots > 1 ? <small> · {facts.slots} slots {view.splitSlots ? `split the ${tokens(facts.launched!)} it was started with` : "share it"}</small> : null}</>
      : facts.launched ? "no window reported" : "no server started by this app")}
    {row(null, "Memory estimate", memory, view.memoryAbove || view.memoryFull)}
    {facts.kind && row(null, "Prompt checkpoints", checkpointText(facts))}
  </dl>;
}

type LocalConnection = { contextTokens: number | null; contextFrom?: "LLAMA_MAX_CTX"; contextRequested?: number };
/**
 * Under the local connection's window field, which saves on the connection as soon as it changes
 * (ServerContextWindow): the parent remounts this note after each save, so the facts are read again
 * and LLAMA_MAX_CTX shows its new copy; the Agent setting comes from the unsaved editor. The
 * connection's window decides the launch; LLAMA_MAX_CTX only follows it for older versions of the app.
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
    <p className="sp-modal-note">Sets the window llama-server starts with, never more than the model was trained for. Empty follows Agent &gt; Context window. A change is saved as soon as you make it and applies when the model loads again (Reload in Local models).</p>
    {connection.contextFrom === "LLAMA_MAX_CTX" && <p className="sp-modal-note" role="note">This value comes from LLAMA_MAX_CTX in config.env{connection.contextRequested
      ? <>, which asks for {tokens(connection.contextRequested)} tokens, below the {tokens(connection.contextTokens ?? 0)} the agent&apos;s tools and a short reply need, so the window is {tokens(connection.contextTokens ?? 0)}</> : null}. Changing the window saves it on this connection at once (Save settings keeps this value there too); LLAMA_MAX_CTX then copies it for older versions of the app.</p>}
    {facts && facts.legacy !== null && !connection.contextFrom && (facts.legacyRequested ?? facts.legacy) !== connection.contextTokens && <p className="sp-modal-note" role="note">This field decides the window. LLAMA_MAX_CTX ({tokens(facts.legacyRequested ?? facts.legacy)} now), which older versions of the app read, becomes its copy as soon as the window changes or settings are saved.</p>}
    {error && <p className="sp-modal-note" role="alert">{error}</p>}
    {facts && <LocalWindowLimits facts={{ ...facts, setting: connection.contextTokens, legacy: null, agent }} />}
  </div>;
}
