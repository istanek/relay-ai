"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { EndpointModels } from "@/lib/types";
import { localModelStarting, serverAddress, type LocalServerStatus } from "@/lib/client/localStart";
import type { ModelReasoningChoice } from "@/lib/models/reasoning";
import { reasoningMenu } from "@/lib/models/reasoningMenu";
import { MODEL_REASONING_LIMIT, modelDisplayName, modelReasoningFor, sameModel, type ModelReference } from "@/lib/storage/uiPreferenceTypes";
import { useUiPreferences } from "./UiPreferences";

type LocalStatus = LocalServerStatus & { error: string | null };

/**
 * running: this chat's task is working, so its model stays until it ends; the Reasoning control still works and, like
 * any change while a task runs (runActive), applies from the next message: a run keeps the choice it started with.
 */
type PickerProps = {
  endpoints: EndpointModels[] | null; choice: ModelReference | null; disabled: boolean; running?: boolean; runActive?: boolean;
  localServer?: LocalStatus | null; botName?: string;
  onChange: (choice: ModelReference) => void; onRefresh: () => void; onManage: () => void;
  /** Opens Settings > Local models, offered under the Local · llama.cpp group. */
  onManageLocal?: () => void;
};

function useModelSelection({ endpoints, localServer, choice, disabled }: PickerProps) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const { preferences, saving, error, update } = useUiPreferences();
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null);
  const localStatus = (connection?: EndpointModels) => localServer && connection?.type === "openai" && serverAddress(connection.baseUrl) === serverAddress(localServer.baseUrl) ? localServer : null;
  // Runtime health is fresher than the provider catalog, particularly while a
  // large model loads or its server exits after a successful load.
  const shownEndpoints = endpoints?.map(connection => {
    const status = localStatus(connection);
    return status && (!status.running || status.loading) ? { ...connection, models: [], error: status.error || "Local model is not loaded." } : connection;
  });
  const count = shownEndpoints?.reduce((sum, item) => sum + item.models.length, 0) ?? 0;
  const id = useId(), endpoint = endpoints?.find(item => item.id === choice?.endpoint);
  const available = Boolean(choice && shownEndpoints?.find(item => item.id === choice.endpoint)?.models.includes(choice.model)), filter = query.toLowerCase().trim();
  const unavailableLabel = (connection?: EndpointModels) => localModelStarting(localStatus(connection)) ? " · loading…" : " · unavailable";
  const matches = (model: ModelReference) => `${model.model} ${endpoints?.find(item => item.id === model.endpoint)?.label || model.endpoint}`.toLowerCase().includes(filter);
  // Search already shows every available match under its connection. Keep offline pins reachable.
  const pinned = preferences.pinnedModels.filter(model => matches(model) &&
    (!filter || !shownEndpoints?.some(item => item.id === model.endpoint && item.models.includes(model.model))));
  const groups = (shownEndpoints ?? []).map(item => ({ ...item, total: item.models.length,
    models: item.models.filter(model => matches({ endpoint: item.id, model })) }))
    .filter(item => item.models.length || (!filter && !item.total))
    .sort((a, b) => Number(!a.total) - Number(!b.total));
  // The selected model's own Reasoning choice, saved like pins; without one its connection's setting applies. The marker
  // and the note say what the model really gets, from what its server reported (lib/models/reasoningMenu.ts).
  const reasoning = choice && endpoint ? reasoningMenu(endpoint, modelReasoningFor(preferences.modelReasoning, choice), choice.model) : null;
  // Saved as soon as no other preference is saving (the provider takes one save at a time); shown meanwhile, and the
  // latest wins: on Windows each arrow key on the closed select is a change.
  const [pendingReasoning, setPendingReasoning] = useState<{ model: ModelReference; value: string } | null>(null);
  useEffect(() => {
    if (saving || !pendingReasoning) return;
    const { model, value } = pendingReasoning, others = preferences.modelReasoning.filter(item => !sameModel(item, model));
    setPendingReasoning(null);
    void update({ modelReasoning: value ? [...others, { ...model, reasoning: value as ModelReasoningChoice }].slice(-MODEL_REASONING_LIMIT) : others });
  }, [saving, pendingReasoning, preferences.modelReasoning, update]);
  const shownReasoning = pendingReasoning && choice && sameModel(pendingReasoning.model, choice) ? pendingReasoning.value : reasoning?.value ?? "";
  const close = (focus = false) => { setOpen(false); if (focus) trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    (search.current ?? root.current?.querySelector<HTMLButtonElement>(".sp-model-menu button:not(:disabled)"))?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const move = (event: React.KeyboardEvent, fromSearch = false) => {
    if (event.key === "Escape") { event.preventDefault(); close(true); return; }
    const options = [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])];
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || !options.length || (fromSearch && ["Home", "End"].includes(event.key))) return;
    event.preventDefault();
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : event.key === "ArrowDown" ? (index + 1) % options.length : (index <= 0 ? options.length : index) - 1;
    options[next]?.focus();
  };
  return {
    open, setOpen, query, setQuery, expanded, setExpanded, preferences, saving, error, update,
    root, trigger, search, localStatus, shownEndpoints, count, id, endpoint, available, filter, unavailableLabel,
    pinned, groups, reasoning, setPendingReasoning, shownReasoning, close, move
  };
}

function ModelRow({ model, pinnedGroup, picker, selection }: {
  model: ModelReference; pinnedGroup: boolean; picker: PickerProps; selection: ReturnType<typeof useModelSelection>;
}) {
  const { choice, running, onChange } = picker;
  const { shownEndpoints, preferences, update, close, unavailableLabel, saving } = selection;
  const connection = shownEndpoints?.find(item => item.id === model.endpoint), online = Boolean(connection?.models.includes(model.model));
  const selected = Boolean(choice && sameModel(choice, model)), isPinned = preferences.pinnedModels.some(item => sameModel(item, model));
  const provider = connection?.label || model.endpoint;
  const togglePin = () => void update({ pinnedModels: isPinned
    ? preferences.pinnedModels.filter(item => !sameModel(item, model)) : [...preferences.pinnedModels, model] });
  return <div className="sp-model-row">
    <button type="button" role="option" aria-label={model.model} aria-selected={selected} disabled={!online || running}
      aria-description={provider} className="sp-model-option" onClick={() => { onChange(model); close(true); }}>
      <span><strong>{modelDisplayName(model.model)}</strong>
        {pinnedGroup && <small>{provider}{online ? "" : unavailableLabel(connection)}</small>}</span>
      {selected && <svg className="rs-line sp-model-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>}
    </button>
    <button type="button" className="sp-model-pin" aria-label={`${isPinned ? "Unpin" : "Pin"} ${model.model} on ${provider}`}
      aria-pressed={isPinned} disabled={saving || (!isPinned && preferences.pinnedModels.length >= 100)} onClick={togglePin}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3L12 17.4l-5.6 3 1.1-6.3L3 9.6l6.2-.9Z" /></svg>
    </button>
  </div>;
}

export default function ModelPicker(props: PickerProps) {
  const selection = useModelSelection(props);
  const {
    endpoints, choice, botName = "this bot", disabled, running = false, runActive = false, onRefresh, onManage, onManageLocal
  } = props;
  const {
    open, setOpen, query, setQuery, expanded, setExpanded, error, root, trigger, search, localStatus, count, id, endpoint,
    available, filter, unavailableLabel, pinned, groups, reasoning, setPendingReasoning, shownReasoning, close, move
  } = selection;
  const row = (model: ModelReference, pinnedGroup = false) => (
    <ModelRow key={JSON.stringify(model)} model={model} pinnedGroup={pinnedGroup} picker={props} selection={selection} />
  );
  // What the model gets when that is not what was chosen (or Claude's note), and that a running task keeps its choice.
  const reasoningNotes = [reasoning?.note ?? "", runActive ? "A task is running: this applies from the next message." : ""].filter(Boolean);
  return <div className="sp-model-control" ref={root} onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) close(); }}>
    <button type="button" ref={trigger} className="sp-model-trigger" aria-label="Model" aria-haspopup="dialog" aria-expanded={open} aria-controls={id} aria-describedby={choice ? `${id}-current` : undefined} disabled={disabled}
      onClick={() => { setQuery(""); setExpanded({}); setOpen(value => !value); }}>
      <span className="sp-model-current"><strong>{choice ? modelDisplayName(choice.model) : endpoints ? "Choose a model" : "Finding models…"}</strong>
        <small id={`${id}-current`}><span className="sp-model-endpoint">{choice ? `${endpoint?.label || choice.endpoint}${available ? "" : unavailableLabel(endpoint)}` : "Local and cloud models"}</span>
          {reasoning?.marker && <span className="sp-model-reasoning-mark"> · {reasoning.marker}</span>}</small></span>
      <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
    </button>
    {open && <div id={id} className="sp-model-menu" role="dialog" aria-label="Choose model" onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close(true); } }}>
      <p className="relay-model-scope">
        {running ? "This task keeps its model. You can change models when it finishes."
          : !endpoints ? "Looking for models…" : count ? "New tasks for " + botName : "No model ready for " + botName}
      </p>
      {count > 0 && <div className="sp-model-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg>
        <input ref={search} type="search" aria-label="Search models" placeholder="Search models or connections…" value={query}
          onChange={event => { setQuery(event.target.value); setExpanded({}); }} onKeyDown={event => move(event, true)} />
      </div>}
      {error && <p className="sp-preference-error" role="alert">{error}</p>}
      <div className="sp-model-options" onKeyDown={event => move(event)}>
        {choice && !available && !filter && <div className="relay-model-choice">
          <strong>{modelDisplayName(choice.model)}</strong>
          <small>{endpoint?.label || choice.endpoint} · {localModelStarting(localStatus(endpoint))
            ? "Loading" : count ? "Unavailable. Choose a replacement below." : "Unavailable"}</small>
        </div>}
        {pinned.length > 0 && <section className="sp-pinned-models" aria-label="Pinned models">
          <h3>Pinned</h3><div role="listbox" aria-label="Pinned models">{pinned.map(model => row(model, true))}</div>
        </section>}
        {groups.length > 0 && <h3 className="sp-picker-section">Connections</h3>}
        {groups.map(group => {
          const isExpanded = Boolean(group.models.length && (expanded[group.id] ?? (Boolean(filter) || group === groups[0])));
          const listId = `${id}-${group.id}`;
          return <div role="group" aria-label={group.label} key={group.id} className={`sp-model-group${group.total ? "" : " is-offline"}`}>
            <div className="sp-model-group-bar">
              <button type="button" className="sp-model-group-title" aria-expanded={isExpanded} aria-controls={listId}
                aria-label={`${isExpanded ? "Collapse" : "Expand"} ${group.label}`} disabled={!group.models.length}
                onClick={() => setExpanded(current => ({ ...current, [group.id]: !isExpanded }))}>
                <svg className="rs-line sp-model-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                <span className="sp-model-server">{group.label}</span>
                {!isExpanded && available && choice?.endpoint === group.id && <span className="sp-model-check" aria-hidden="true">✓</span>}
                <small>{localModelStarting(localStatus(group)) ? "Loading…" : group.total
                  ? filter ? `${group.models.length} / ${group.total}` : group.total : group.error ? "Offline" : "No models"}</small>
              </button>
              {onManageLocal && localStatus(group) && <button type="button" className="sp-model-group-manage"
                aria-label="Manage local models" onClick={() => { close(); onManageLocal(); }}>
                <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z" /></svg>
              </button>}
            </div>
            <div id={listId} role="listbox" aria-label={`${group.label} models`} hidden={!isExpanded}>{isExpanded && group.models.map(model => row({ endpoint: group.id, model }))}</div>
          </div>;
        })}
        {filter && !groups.length && !pinned.length && <p className="sp-model-empty">No matching models.</p>}
        {!count && endpoints && <p className="sp-model-empty">
          {endpoints.length ? "Check your connections or load a local model." : "Connect a provider or start a model on this computer."}
        </p>}
      </div>
      {reasoning && choice && available && <div className="sp-model-reasoning">
        <div className="sp-model-reasoning-row">
          <div>
            <label htmlFor={`${id}-reasoning`}>Reasoning</label>
            <span id={`${id}-target`} className="sp-model-reasoning-target">{modelDisplayName(choice.model)}</span>
          </div>
          {/* A focused control that turns disabled while saving loses keyboard focus. */}
          <select id={`${id}-reasoning`} value={shownReasoning} disabled={reasoning.disabled}
            aria-describedby={[`${id}-target`, ...reasoningNotes.map((_, index) => `${id}-reasoning-note-${index}`)].join(" ")}
            onChange={event => setPendingReasoning({ model: choice, value: event.target.value })}>
            {reasoning.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        {reasoningNotes.map((note, index) => <p key={index} id={`${id}-reasoning-note-${index}`} className="sp-model-reasoning-note">{note}</p>)}
      </div>}
      <footer>
        {(endpoints?.length ?? 0) > 0 && <button type="button" onClick={onRefresh}>
          <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6" /></svg>
          {count ? "Refresh" : "Retry"}
        </button>}
        {onManageLocal && !groups.some(group => localStatus(group)) &&
          <button type="button" onClick={() => { close(); onManageLocal(); }}>Local models</button>}
        <button type="button" onClick={() => { close(); onManage(); }}>{endpoints?.length ? "Manage connections" : "Add connection"}</button>
      </footer>
    </div>}
  </div>;
}
