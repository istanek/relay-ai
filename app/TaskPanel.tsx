"use client";
import { useId, useRef, useState, type ReactNode } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import type { TaskPanelState, TaskPanelTab } from "@/lib/client/taskPanelState";
import CodeReview from "./CodeReview";
import TeamActivityView from "./TeamActivityView";
import "./teamPanel.css";

import WorkspaceBrowser from "./WorkspaceBrowser";
import type { ReviewFile } from "./CodeReview";
import { ICONS } from "@/lib/client/icons";

const tabs: { id: TaskPanelTab; name: string }[] = [
  { id: "team", name: "Team" }, { id: "browser", name: "Browser" }, { id: "code", name: "Files" },
];

type PanelProps = {
  stopTask?: ReactNode; routingNote?: string;
  panel: TaskPanelState; runId: string | null; running: boolean; bot: BotIdentity; notice: string; active: boolean;
  onTab: (tab: TaskPanelTab) => boolean; onClose: () => void; onEditLockChange: (locked: boolean) => void;
  onOpenConversation: (id: string) => void; onChangeFolder: () => void; browseWorkspace: boolean;
  onBrowseWorkspace: (value: boolean) => void; onReviewFile: (target: ReviewFile) => void;
};

export default function TaskPanel({ panel, runId, running, bot, notice, active, stopTask, routingNote, onTab, onClose, onEditLockChange,
  onOpenConversation, browseWorkspace, onBrowseWorkspace, onChangeFolder, onReviewFile }: PanelProps) {
  const id = useId(), buttons = useRef<(HTMLButtonElement | null)[]>([]);
  // Keep the choice across workspace tabs. Each new task starts with its assignment tree.
  const [byAgentFor, setByAgentFor] = useState<string | null>(null);
  const folder = useRef<HTMLButtonElement>(null);
  const target = panel.tab === "browser" ? panel.browser : panel.tab === "code" ? panel.code : null;
  const selected = target?.kind === "file" ? target.path.replaceAll("\\", "/") : undefined;
  const browsing = panel.tab === "code" && (!target || browseWorkspace);
  const toggleFolder = () => {
    if (panel.locked) return;
    onBrowseWorkspace(!browsing);
    if (browsing) requestAnimationFrame(() => folder.current?.focus());
  };
  return <section className="sp-task-panel" aria-label="Task workspace" onKeyDown={event => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (browsing && target) toggleFolder();
    else onClose();
  }}>
    <header className="sp-task-panel-tabs">
      <div role="tablist" aria-label="Task views">{tabs.map((tab, index) =>
        <button key={tab.id} ref={node => { buttons.current[index] = node; }} type="button" role="tab"
          id={`${id}-${tab.id}`} aria-controls={`${id}-content`} aria-selected={panel.tab === tab.id} tabIndex={panel.tab === tab.id ? 0 : -1}
          onClick={() => onTab(tab.id)} onKeyDown={event => {
            const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
              : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
            if (next !== null) { event.preventDefault(); if (onTab(tabs[next].id)) buttons.current[next]?.focus(); }
          }}>{tab.name}{panel.tab !== tab.id && (tab.id === "browser" ? panel.browser : tab.id === "code" ? panel.code : null)
            && <i aria-label="Content available" />}</button>)}</div>
      {panel.tab === "code" && target && <button type="button" className="sp-show-folder" ref={folder}
        disabled={panel.locked} aria-pressed={browsing} onClick={toggleFolder}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d={ICONS.folder} /></svg>
        <span className="sp-visually-hidden">{browsing ? "Return to file" : "Show files"}</span>
      </button>}
      {stopTask}
      <button type="button" className="sp-task-panel-close" aria-label="Close task panel" onClick={onClose}>×</button>
    </header>
    <div id={`${id}-content`} role="tabpanel" aria-labelledby={`${id}-${panel.tab}`} className="sp-task-panel-content">
      {panel.tab === "team" && <TeamActivityView routingNote={routingNote} key={runId || "pending"} runId={runId} running={running} bot={bot}
        mode={runId && byAgentFor === runId ? "agents" : "tasks"} onMode={mode => setByAgentFor(mode === "agents" ? runId : null)}
        active={active} onOpenConversation={onOpenConversation} />}
      {panel.tab === "code" && <WorkspaceBrowser key={`${runId}:${selected ?? ""}`} runId={runId || undefined}
        selected={selected} visible={browsing && active}
        onChangeFolder={onChangeFolder} onReviewFile={onReviewFile} />}
      {target && <div className="sp-document" hidden={browsing}>
        <CodeReview target={target} embedded onClose={onClose} onEditLockChange={onEditLockChange} notice={notice} />
      </div>}
      {panel.tab === "browser" && !target && <div className="sp-task-panel-empty">
        <h2>Agent browser</h2><p>When the agent opens a page, its live view will appear here.</p>
      </div>}
    </div>
  </section>;
}
