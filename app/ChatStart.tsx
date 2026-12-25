"use client";

import { useEffect, useRef } from "react";
import type { Conversation, EndpointModels } from "@/lib/types";
import { localStart, type LocalServerStatus } from "@/lib/client/localStart";
import { ExportObsidianButton } from "./ObsidianSettings";
import { LineIcon } from "./ChatHistory";

export function ChatOptions({ current, running, visible, onSession, onConfigure, busy }: {
  current?: string | null; running: boolean; visible: boolean; onSession: () => void; onConfigure: () => void; busy: boolean;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return <details ref={menu} className="rs-options"
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget) event.currentTarget.open = false;
    }}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }}>
    <summary className="rs-session-toggle" aria-label="Chat options">•••</summary>
    <div>
      <button type="button" onClick={event => {
        event.currentTarget.closest("details")!.open = false; onSession();
      }}><LineIcon name="panel" />{visible ? "Hide session panel" : "Show session panel"}</button>
      <button type="button" disabled={busy} onClick={event => {
        event.currentTarget.closest("details")!.open = false; onConfigure();
      }}><LineIcon name="settings" />Agent settings</button>
      {current && <ExportObsidianButton key={current} kind="chat" conversationId={current} label="Export chat to Obsidian" disabled={running} />}
    </div>
  </details>;
}

export default function ChatStart({ endpoints, selected, model, failed, server, onConnect, onLocal, retry }: {
  endpoints: EndpointModels[] | null; selected?: EndpointModels; model?: string; failed: boolean; server: LocalServerStatus | null;
  onConnect: () => void; onLocal: () => void; retry: () => void;
}) {
  const hasModels = endpoints?.some(endpoint => endpoint.models.length);
  const offline = failed || selected?.error || (!hasModels && endpoints?.some(endpoint => endpoint.error));
  const missing = model && !selected?.models.includes(model);
  const ready = endpoints && model && !offline && !missing;
  const choose = () => document.querySelector<HTMLButtonElement>(".sp-model-trigger")?.click();
  const local = failed ? null : localStart({ endpoints, selected, server });
  if ((!endpoints && !failed) || local === "checking") return <div className="rs-start" role="status">Checking models…</div>;
  if (local === "loading") return <div className="rs-start" data-loading>
    <h1>Your local model is loading<i className="sp-bot-working" aria-hidden="true" /></h1>
    <p role="status">{server?.loading ? `${server.loading} is` : "The last model you used is"} starting on this computer.
      A large model can take a few minutes. Write your message now and send it when the model is ready.</p>
    <div>{hasModels ? <button type="button" onClick={choose}>Change model</button>
      : <button type="button" onClick={onLocal}>Local models</button>}</div>
  </div>;
  if (ready) return <div className="rs-start"><h1>What would you like to prepare?</h1></div>;
  const title = offline ? "Connection unavailable" : missing ? "Model unavailable" : hasModels ? "Choose a model" : "Connect a model";
  return <div className="rs-start">
    <h1>{title}</h1>
    <p role="status">{offline ? "Check your connection or run a local model. Your draft will stay here."
      : missing ? `${model} is missing from the current model list.`
        : hasModels ? "Choose which model should answer." : "Use a connected service or run a model on this computer."}</p>
    <div>
      {offline && <button type="button" onClick={retry}>Try again</button>}
      {(hasModels || (missing && !offline)) && <button type="button" onClick={choose}>{model ? "Change model" : "Choose model"}</button>}
      {!hasModels && <button type="button" onClick={onConnect}>{offline ? "Connections" : "Connect a service"}</button>}
      {!hasModels && <button type="button" onClick={onLocal}>Run locally</button>}
    </div>
  </div>;
}

/** The latest work for this agent. Pending approvals take precedence over recency. */
export function ResumeWork({ chats, onOpen }: { chats: Conversation[]; onOpen: (id: string) => void }) {
  const items = chats.filter(chat => chat.lastRunId || chat.running || chat.awaitingApproval)
    .sort((a,b) => Number(!!b.awaitingApproval) - Number(!!a.awaitingApproval) || b.updated - a.updated).slice(0, 3);
  if (!items.length) return null;
  return <section className="rs-resume" aria-label="Recent work">
    <h2>Pick up where you left off</h2>
    {items.map(chat => {
      const needsReview = chat.awaitingApproval || chat.lastRunStatus === "needs_review";
      const label = chat.awaitingApproval ? "Review request" : needsReview ? "Review result"
        : chat.running ? "In progress" : chat.lastRunStatus === "failed" ? "View issue" : "Open chat";
      return <button key={chat.id} type="button" onClick={() => onOpen(chat.id)} data-attention={needsReview}>
        <span>{chat.title}</span><small>{label} <span aria-hidden="true">→</span></small>
      </button>;
    })}
  </section>;
}
