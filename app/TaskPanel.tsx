"use client";
import { useId, useRef } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import type { TaskPanelState, TaskPanelTab } from "@/lib/client/taskPanelState";
import CodeReview from "./CodeReview";
import TeamActivityView from "./TeamActivityView";
import "./teamPanel.css";

const tabs: { id: TaskPanelTab; name: string; icon: string }[] = [
  { id: "team", name: "Team", icon: "◇" }, { id: "browser", name: "Browser", icon: "◎" }, { id: "code", name: "Code & files", icon: "⌘" },
];
export default function TaskPanel({ panel, runId, running, bot, notice, active, onTab, onClose, onEditLockChange, onOpenConversation, onBrowseWorkspace }: {
  panel: TaskPanelState; runId: string | null; running: boolean; bot: BotIdentity; notice: string; active: boolean;
  onTab: (tab: TaskPanelTab) => boolean; onClose: () => void; onEditLockChange: (locked: boolean) => void;
  onOpenConversation: (id: string) => void; onBrowseWorkspace: () => void;
}) {
  const id = useId(), buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const target = panel.tab === "browser" ? panel.browser : panel.tab === "code" ? panel.code : null;
  return <section className="sp-task-panel" aria-label="Task workspace" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
    <header className="sp-task-panel-tabs">
      <div role="tablist" aria-label="Task views">{tabs.map((tab, index) => <button key={tab.id} ref={node => { buttons.current[index] = node; }} type="button" role="tab"
        id={`${id}-${tab.id}`} aria-controls={`${id}-content`} aria-selected={panel.tab === tab.id} tabIndex={panel.tab === tab.id ? 0 : -1}
        onClick={() => onTab(tab.id)} onKeyDown={event => {
          const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
          if (next !== null) { event.preventDefault(); if (onTab(tabs[next].id)) buttons.current[next]?.focus(); }
        }}><span aria-hidden="true">{tab.icon}</span>{tab.name}{(tab.id === "browser" ? panel.browser : tab.id === "code" ? panel.code : null) && <i aria-label="Content available" />}</button>)}</div>
      <button className="sp-task-panel-close" type="button" aria-label="Close task panel" onClick={onClose}>×</button>
    </header>
    <div id={`${id}-content`} role="tabpanel" aria-labelledby={`${id}-${panel.tab}`} className="sp-task-panel-content">
      {panel.tab === "team" ? <TeamActivityView key={runId || "pending"} runId={runId} running={running} bot={bot} active={active} onOpenConversation={onOpenConversation} />
        : target ? <CodeReview target={target} embedded onClose={onClose} onEditLockChange={onEditLockChange} notice={notice} />
        : <div className="sp-task-panel-empty"><span aria-hidden="true">{panel.tab === "browser" ? "◎" : "⌘"}</span><h2>{panel.tab === "browser" ? "Agent browser" : "Code & files"}</h2><p>{panel.tab === "browser" ? "When the agent opens a browser, its live view will appear here." : "Open a file or code block from the chat. Files the agent works on will also appear here."}</p>
          {panel.tab === "code" && <button type="button" className="sp-task-panel-browse" onClick={onBrowseWorkspace}>
            Show the files of the working folder</button>}</div>}
    </div>
  </section>;
}
