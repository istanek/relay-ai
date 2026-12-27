"use client";

import { useEffect, useRef, useState } from "react";
import type { Conversation } from "@/lib/types";
import RelayMark from "./RelayMark";

const paths = {
  chat: "M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 3V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  tasks: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-12 5h4", new: "M5 12h14M12 5v14",
  team: "M15 20v-1a6 6 0 0 0-12 0v1M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M16 4a3 3 0 0 1 0 6M18 14q4 1 3 6",
  settings: "M3 7h6m4 0h8M3 17h9m4 0h5M9 5h4v4H9zM12 15h4v4h-4z",
  panel: "M3 4h18v16H3zM14 4v16", activity: "M3 12h4l3-7 4 14 3-7h4",
};
export function LineIcon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" className="rs-line" aria-hidden="true"><path d={paths[name]} /></svg>;
}

type HistoryProps = {
  chats: Conversation[]; current?: string | null; tasks: boolean; agents: boolean; running: boolean;
  locked: boolean; busy: boolean; onNew: () => void; onSearch: () => void; onSettings: () => void;
  onTasks: () => void; onAgents: () => void; onOpen: (id: string) => void; onDelete: (id: string, title: string) => void;
  refresh: () => Promise<unknown>;
};

type Rename = {
  error: string; editing: string | null; saving: boolean; draft: string; onChange: (draft: string) => void;
  onEdit: (id: string | null) => void; onSave: (id: string) => Promise<void>;
};

function useRename(refresh: HistoryProps["refresh"]): Rename {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, onChange] = useState(""), [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const onEdit = (id: string | null) => { setError(""); setEditing(id); };
  const onSave = async (id: string) => {
    const title = draft.trim();
    if (!title || saving) return;
    setSaving(true); setError("");
    try {
      const response = await fetch(`/api/conversations/${id}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }),
      });
      if (!response.ok) throw new Error();
      await refresh();
      setEditing(null);
    } catch { setError("Could not rename this chat. Try again."); }
    finally { setSaving(false); }
  };
  return { editing, saving, draft, error, onChange, onEdit, onSave };
}

function HistoryRow({ chat, actions }: { chat: Conversation; actions: HistoryProps & Rename }) {
  const { current, editing, saving, draft, onEdit, onSave } = actions;
  const [tools, show] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const focus = () => requestAnimationFrame(() => row.current?.querySelector<HTMLButtonElement>(".rs-more")?.focus());
  const cancel = () => { show(false); onEdit(null); focus(); };
  return <div ref={row} data-conversation-id={chat.id}
    className={"sp-rail-row" + (current === chat.id ? " active" : "")}
    onKeyDown={event => {
      if (event.key === "Escape" && (editing === chat.id || tools)) {
        event.stopPropagation(); event.preventDefault();
        if (!saving) cancel();
      }
    }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) show(false); }}>
    {editing === chat.id
      ? <form className="sp-rename-form" onSubmit={event => { event.preventDefault(); void onSave(chat.id).then(focus); }}>
          <input className="sp-rail-rename" aria-label="Chat name" value={draft} maxLength={120} readOnly={saving} autoFocus
            onChange={event => actions.onChange(event.target.value)} />
          {actions.error && <small role="alert">{actions.error}</small>}
          <span><button type="submit" disabled={saving || !draft.trim()} aria-label="Save chat name">Save</button>
            <button type="button" disabled={saving} onClick={cancel}>Cancel</button></span>
        </form>
      : <>
        <button type="button" className="sp-rail-item" data-navigate aria-current={current === chat.id ? "page" : undefined}
          onClick={() => actions.onOpen(chat.id)} disabled={actions.locked}>
          {chat.delegation ? <small aria-label="Delegated session">↳</small> : <LineIcon name="chat" />}
          <span>{chat.title}</span>
          {chat.awaitingApproval || chat.lastRunStatus === "needs_review"
            ? <small data-waiting="true" aria-label="Needs your review">●</small>
            : chat.running && <small className="sp-background-dot" aria-label="Agent is running">●</small>}
        </button>
        {!chat.delegation && <button className="rs-more" disabled={saving} type="button" aria-expanded={tools} aria-label={`Actions for ${chat.title}`}
          onClick={() => {
            show(!tools);
            if (!tools) requestAnimationFrame(() => row.current?.scrollIntoView({ block: "nearest" }));
          }}>•••</button>}
        {tools && <div className="rs-history-tools">
          <button type="button" aria-label={`Rename ${chat.title}`} onClick={() => {
            show(false); actions.onChange(chat.title); onEdit(chat.id);
          }}>Rename</button>
          <button type="button" disabled={actions.running} aria-label={`Delete ${chat.title}`}
            onClick={() => { show(false); focus(); actions.onDelete(chat.id, chat.title); }}>Delete</button>
        </div>}
      </>}
  </div>;
}

export default function ChatHistory(props: HistoryProps) {
  const actions = { ...props, ...useRename(props.refresh) };
  const history = useRef<HTMLDivElement>(null);
  const current = props.chats.find(chat => chat.id === props.current)?.id;
  // Search and agent switching can open a conversation outside the visible part of the list.
  useEffect(() => {
    if (current) history.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return <nav id="conversation-sidebar" className="sp-sidebar" aria-label="Chats">
    <div className="rs-brand"><RelayMark />Relay</div>
    <div className="sp-rail">
      <button type="button" className="sp-rail-item sp-new-chat" data-navigate onClick={props.onNew} disabled={props.locked}
        aria-current={!props.current && !props.tasks && !props.agents ? "page" : undefined}>
        <LineIcon name="new" /><span>New chat</span>
      </button>
      <button type="button" className="sp-rail-item sp-search-chats" data-navigate aria-label="Search chats"
        disabled={props.busy} onClick={props.onSearch}><LineIcon name="search" /><span>Search</span><kbd>Ctrl K</kbd></button>
      <button type="button" className="sp-rail-item" data-navigate aria-current={props.tasks ? "page" : undefined}
        onClick={props.onTasks}><LineIcon name="tasks" /><span>Tasks</span></button>
      <button type="button" className="sp-rail-item" data-navigate aria-current={props.agents ? "page" : undefined}
        onClick={props.onAgents}><LineIcon name="team" /><span>Agents</span></button>
      {props.chats.length > 0 && <>
        <div className="sp-rail-label">Recent chats</div>
        <div className="rs-history" ref={history}>
          {props.chats.map(chat => <HistoryRow key={chat.id} chat={chat} actions={actions} />)}
        </div>
      </>}
    </div>
    <div className="sp-rail-bottom">
      <button className="sp-agent-settings-button" data-navigate type="button" onClick={props.onSettings}>
        <LineIcon name="settings" />Settings
      </button>
    </div>
  </nav>;
}
