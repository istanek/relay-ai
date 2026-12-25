"use client";
import { useRef, useState } from "react";
import type { OfflineModel } from "@/lib/models/offlineModels";
import DecisionModelControl from "./DecisionModelControl";
import { requestedWindow, type LocalWindowFacts } from "@/lib/models/localWindow";
import LocalModelImageSupport, { imageChip } from "./LocalModels";

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const kilo = (tokens: number) => `${Math.round(tokens / 1024)}K`;
const SOURCE = { setting: "server context window", legacy: "LLAMA_MAX_CTX", agent: "Agent context window" } as const;
const chevron = <svg className="sp-lm-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>;

/** The window a model starts with: the requested window, never more than it was trained for. */
function loadsAt(model: OfflineModel, facts: LocalWindowFacts | null): string {
  if (!facts) return "";
  const requested = requestedWindow(facts);
  return model.trainedContext > 0 && model.trainedContext < requested.tokens
    ? `Loads with ${model.trainedContext.toLocaleString("en-US")} tokens (the model's maximum)`
    : `Loads with ${requested.tokens.toLocaleString("en-US")} tokens (${SOURCE[requested.source]})`;
}

const DECISION_NOTE = "It answers Jev's questions and cannot chat. Run starts it beside the chat model. Jev asks it when Settings > Answer checks "
  + "has Decision model set to This computer and no address is given. It stops after ten minutes without a question and starts again when one comes.";

/**
 * Installed models, one row each: what it is, at most two chips, one primary action and one Details
 * button. Details stay mounted while closed, so image preparation keeps its progress and state.
 */
export default function InstalledModels({ models, serverImages, busy, serverLoading, changing, blocked, loadable = false, libraryDisabled, facts, onLoad, onDelete, onPrepared,
  group = "" }: {
  /** Set for a second list on the page (the decision models), so that its rows' ids and its name differ from the first. */
  group?: string;
  models: OfflineModel[]; serverImages?: boolean; busy: string | null; serverLoading: string | null;
  /** A model is loading or stopping, or Delete runs: no other change may start. */
  changing: boolean;
  /** Why a model cannot be changed now (a chat runs), or "". */
  blocked: string;
  /** Load is available although a chat runs: no model runs that it could take away. */
  loadable?: boolean; libraryDisabled: boolean; facts: LocalWindowFacts | null;
  onLoad: (model: OfflineModel) => void; onDelete: (model: OfflineModel) => void; onPrepared: () => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({}), [progress, setProgress] = useState<Record<string, number>>({});
  const opened = useRef(new Set<string>());
  const toggle = (file: string, value?: boolean) => setOpen(current => ({ ...current, [file]: value ?? !current[file] }));
  const reportProgress = (file: string, share: number | null) => {
    setProgress(current => {
      if (share === null) { if (!(file in current)) return current; const next = { ...current }; delete next[file]; return next; }
      return current[file] === share ? current : { ...current, [file]: share };
    });
    // Preparation opens the row once, so its progress and Cancel are in view; closing it again sticks.
    if (share !== null && !opened.current.has(file)) { opened.current.add(file); toggle(file, true); }
    if (share === null) opened.current.delete(file);
  };
  const changeReason = changing ? "Wait for the current model change to finish." : blocked;
  return <ul className="sp-local-list" aria-label={group ? "Decision models" : "Downloaded models"}>
    {models.map((model, index) => {
      const gguf = model.format !== "safetensors", expanded = Boolean(open[model.file]), id = `sp-lm-details-${group}${index}`;
      // A decision model takes no images: its chip says what it is instead.
      const chip = model.decision ? null : imageChip(model, model.loaded ? serverImages : undefined), preparing = progress[model.file];
      const place = !gguf ? model.availability === "incomplete" ? "Incomplete download" : "Needs a separate server" : model.external ? "External file" : "";
      const loading = busy === model.file || serverLoading === model.name;
      const meta = [gib(model.bytes), gguf ? "GGUF" : "Safetensors", model.quantization, model.architecture, model.trainedContext > 0 ? `trained to ${kilo(model.trainedContext)}` : ""].filter(Boolean).join(" · ");
      const openImages = () => { toggle(model.file, true); requestAnimationFrame(() => document.getElementById(id)?.querySelector<HTMLElement>("[role=group] button, [role=group]")?.focus()); };
      return <li key={model.file} className={[model.loaded && "loaded", expanded && "is-open"].filter(Boolean).join(" ") || undefined}>
        <div className="sp-lm-row">
          <div className="sp-lm-row-main"><strong>{model.name}</strong><small>{gib(model.bytes)} · {model.external ? "On this device" : "Installed"}</small></div>
          <div className="sp-lm-chips">
            {preparing !== undefined ? <button type="button" className="sp-lm-chip is-accent" onClick={openImages}>Preparing images {Math.round(preparing * 100)}%</button>
              : chip && (chip.actionable ? <button type="button" className={`sp-lm-chip is-${chip.tone}`} onClick={openImages}>{chip.label}</button>
                : <span className={`sp-lm-chip is-${chip.tone}`}>{chip.label}</span>)}
            {place && <span className={place === "Incomplete download" ? "sp-lm-chip is-warn" : "sp-lm-chip"}>{place}</span>}
            {model.decision && <span className="sp-lm-chip is-accent">Decision model</span>}
          </div>
          <div className="sp-lm-slot">
            {gguf && (model.decision ? <DecisionModelControl file={model.file} name={model.name} />
              : loading ? <button type="button" disabled>Loading…</button>
              : model.loaded ? <span className="sp-lm-chip is-running">Running</span>
              : <button type="button" disabled={changing || Boolean(blocked) && !loadable} onClick={() => onLoad(model)}>Load</button>)}
          </div>
          <button type="button" className="sp-lm-details-toggle" aria-expanded={expanded} aria-controls={id} aria-label={`Details for ${model.name}`} onClick={() => toggle(model.file)}>Details{chevron}</button>
        </div>
        <div className="sp-lm-row-details" id={id} hidden={!expanded}>
          <div className="sp-lm-kv"><span>Model details</span><p>{meta}</p></div>
          {model.decision && <div className="sp-lm-kv"><span>Decision model</span><p>{DECISION_NOTE}</p></div>}
          {gguf && !model.decision && <section className="sp-lm-kv" aria-label="Image support"><span>Image support</span>
            <LocalModelImageSupport model={model} disabled={libraryDisabled} supportsImages={model.loaded ? serverImages : undefined} onPrepared={onPrepared} onProgress={share => reportProgress(model.file, share)} /></section>}
          {!gguf && <div className="sp-lm-kv"><span>Serving</span><p>{model.reason}</p>
            {model.requestedRuntime && <p>Selected server: {model.requestedRuntime === "vllm" ? "vLLM" : "SGLang"}. Check its support for this model before serving.</p>}</div>}
          <div className="sp-lm-kv"><span>File</span><p>{model.external ? "External file · the original stays where it is" : "In the app's model library"}</p><code>{model.file}</code></div>
          <div className="sp-lm-row-foot">
            {model.repo && <a href={`https://huggingface.co/${model.repo}`} target="_blank" rel="noreferrer">{gguf ? "Model card ↗" : "Model card and serving instructions ↗"}</a>}
            {gguf && !model.decision && <span>{loadsAt(model, facts)}</span>}
            {(model.deleteDirectory || model.external) && (model.loaded ? <span className="sp-lm-note">Stop the model to {model.external ? "hide" : "delete"} it.</span>
              : <button type="button" className="sp-lm-danger" disabled={Boolean(changeReason)}
                aria-label={model.external ? `Hide ${model.name} from the list` : `Delete ${model.name} from library`} onClick={() => onDelete(model)}>{model.external ? "Hide from list…" : "Delete from library…"}</button>)}
          </div>
        </div>
      </li>;
    })}
  </ul>;
}
