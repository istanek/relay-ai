"use client";

import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { markdownCache, renderMarkdown } from "@/lib/client/markdownRender";
import { answerPart, presentResponses, presentWork, stepSummary, turnActionsPartId, workStatus } from "@/lib/client/responsePresentation";
import type { ResponsePart, PresentedResponse, WorkStretch } from "@/lib/client/responsePresentation";
import { detectLanguage } from "@/lib/prompt/responseLanguage";
import BotAvatar from "./BotAvatar";
import CodeBlock from "./CodeBlock";
import { CopyCodeButton } from "./CodeReview";
import SpeechPlayback from "./SpeechPlayback";
import StageAttachments from "./StageAttachments";
import styles from "./turnResponses.module.css";
import ChatMarkdownLink, { ChatArtifactContext } from "./ChatMarkdownLink";
import type { AgentRun } from "@/lib/types";
import { roundStatus, type ContextInfo } from "@/lib/client/chatView";

const COMPONENTS = { pre: CodeBlock, a: ChatMarkdownLink };

/**
 * A reply's own language on its container. The interface is English and so is <html lang>, which made a screen reader
 * read Czech replies with English pronunciation (audit 2026-10-21). Undefined when the text does not say.
 */
export const replyLanguage = (text: string) => detectLanguage(text.slice(0, 2000))?.code;
/**
 * About 1.5 million characters of finished replies: a few long chats, about 30 MB of trees in production. Development
 * elements carry debug stacks (about six times the memory), so the dev server keeps far fewer.
 */
const finished = markdownCache(COMPONENTS, process.env.NODE_ENV === "production" ? 1_500_000 : 200_000);

/**
 * The reply being written shows new text every 80-250 ms (longer replies take longer to parse), not on every
 * token: each update parses the whole reply again. The full text shows as soon as the reply stops being live.
 */
function useThrottledText(text: string, live: boolean): string {
  const [shown, setShown] = useState(text);
  const shownAt = useRef(0);
  useEffect(() => {
    // Kept current while not live, so a reply that becomes live again (a recovered run) never shows older text.
    if (!live) { if (text !== shown) setShown(text); return; }
    if (text === shown) return;
    const interval = Math.min(250, Math.max(80, text.length / 100));
    const timer = setTimeout(() => { shownAt.current = performance.now(); setShown(text); }, Math.max(0, shownAt.current + interval - performance.now()));
    return () => clearTimeout(timer);
  }, [text, live, shown]);
  return live ? shown : text;
}

/** Parses again only when its text changes; a finished reply comes from the cache. */
const ResponseText = memo(function ResponseText({ content, live = false }: { content: string; live?: boolean }) {
  const shown = useThrottledText(content, live);
  return useMemo(() => live ? renderMarkdown(shown, COMPONENTS) : finished.get(shown), [shown, live]);
});

/** The rows themselves, shared by the live list and the folded one so they cannot drift apart. */
export function StepRows({ steps }: { steps: NonNullable<ResponsePart["steps"]> }) {
  return <ol className="sp-run-steps" aria-label="Steps">
    {steps.map(step => <li key={step.id} data-step-id={step.id} data-state={step.state}>
      <span aria-hidden="true">{step.state === "active" ? "◌" : step.state === "queued" ? "○" : step.state === "done" ? "✓" : step.state === "unverified" ? "?" : "!"}</span>
      <div><strong>{step.label}</strong>{step.detail && <small>{step.detail}</small>}<StageAttachments attachments={step.attachments} /></div>
    </li>)}
  </ol>;
}

/**
 * The work of a running turn in one line: what it does now ("Running a command", "Thinking") and how many steps it took,
 * or, once the run went on, what was done. The rows are not in the page until the line is opened.
 */
function WorkLine({ stretch, status }: { stretch: WorkStretch; status: string | null }) {
  const [open, setOpen] = useState(false);
  const count = stretch.steps.length, failed = stretch.steps.filter(step => step.state === "error").length;
  if (!stretch.rounds.length) return status ? <p className={styles.work} data-working>{status}</p> : null;
  const taken = count > 0 && ` · ${count} ${count === 1 ? "step" : "steps"}${failed ? ` · ${failed} failed` : ""}`;
  return <details className={styles.work} aria-label="Steps of this work" data-working={status ? true : undefined}
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{status ? <><strong>{status}</strong>{taken && <span>{taken}</span>}</> : <span>{stepSummary(stretch.steps) || "Thought"}</span>}</summary>
    {open && <div className={`sp-live-steps ${styles.workRounds}`}>{stretch.rounds.map(round => <div key={round.id} data-bot-id={round.bot.id}>
      {round.thinking && <pre className={styles.thinking} aria-label={`${round.bot.name} thinking`}>{round.thinking}</pre>}
      {round.steps.length > 0 && <StepRows steps={round.steps} />}
    </div>)}</div>}
  </details>;
}

/** A review replaces the presentation, never the archived prose. Only a complete,
 * explicitly linked candidate closes this disclosure; ordinary progress cannot. */
function EarlierAnswer({ part, searchMatch }: { part: PresentedResponse; searchMatch: boolean }) {
  const superseded = part.earlierVersion === "superseded";
  const [open, setOpen] = useState(!superseded || searchMatch);
  const touched = useRef(false);
  useEffect(() => { if (superseded && !touched.current && !searchMatch) setOpen(false); }, [superseded, searchMatch]);
  useEffect(() => { if (searchMatch) setOpen(true); }, [searchMatch]);
  return <>
    {!superseded && <p className={styles.corrected} role="status"><strong>{part.earlierVersion === "pending" ? "Revising after Jev review…" : "Revision not completed"}</strong>
      {part.earlierVersion === "unfinished" && " · The earlier answer remains available below."}</p>}
    <details className={styles.earlier} data-response-status="earlier-version" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary onClick={() => { touched.current = true; }}>Earlier version <span>· {part.bot.name}</span></summary>
      {open && <>
        <div className="sp-author"><BotAvatar bot={part.bot} /><strong>{part.bot.name}</strong></div>
        <div className="sp-reply" lang={replyLanguage(part.content)}><ResponseText content={part.content} /></div>
        <div className="sp-message-actions"><CopyCodeButton content={part.content} label="Copy earlier version" iconOnly /><SpeechPlayback id={part.id} /></div>
        {(part.corrected || part.thinking) && <details className={styles.audit}><summary>Review details</summary>
          {part.corrected && <p>{part.corrected}</p>}
          {part.thinking && <pre className={styles.thinking} aria-label={`${part.bot.name} thinking`}>{part.thinking}</pre>}
        </details>}
      </>}
    </details>
  </>;
}

function TurnResponses({ regenerate, parts, done, onOpenBot, run, preserveUpdates = false, afterPart, searchMessageId, promptCost }: { parts: ResponsePart[]; done: boolean; onOpenBot?: (botId: string) => void; run?: Pick<AgentRun, "id" | "workspace"> & Partial<Pick<AgentRun, "status" | "ended">>; preserveUpdates?: boolean; afterPart?: (part: ResponsePart) => ReactNode; searchMessageId?: string;
  /** The size and wait of the prompt the working round is reading (roundStatus). */
  regenerate?: ReactNode; promptCost?: ContextInfo["promptCost"] }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const runId = run?.id, workspace = run?.workspace;
  const lastAuthor = new Map<string, string>();
  let previous: string | undefined;
  for (const part of parts) {
    if (!part.content.trim()) continue;
    if (previous !== part.bot.id) lastAuthor.set(part.id, part.bot.name);
    previous = part.bot.id;
  }
  const artifactContext = useMemo(() => runId && workspace ? { id: runId, workspace } : undefined, [runId, workspace]);
  // Live prose stays on screen in order, with the work between it in one line each. Finished: the answer, with the
  // rest in history.
  // A coding timeline keeps its dispatch rounds as durable insertion points for the worker and subsequent review.
  const keepTimeline = Boolean(afterPart);
  const { visible, history, activeMessageId } = useMemo(() => presentResponses(parts, !done || preserveUpdates || keepTimeline, !done), [parts, done, preserveUpdates, keepTimeline]);
  // While the run works, every round is a place where a line of work can stand; the reasoning is inside those lines, so
  // Run activity is for finished turns.
  const panels = new Map(parts.map(part => [part.id, afterPart?.(part)]));
  const hasPanel = (panel: ReactNode) => Array.isArray(panel) ? panel.length > 0 : Boolean(panel);
  const panelIds = parts.filter(part => hasPanel(panels.get(part.id))).map(part => part.id).join(" ");
  const work = useMemo(() => {
    const ids = new Set(panelIds.split(" "));
    return done ? null : presentWork(parts, id => ids.has(id));
  }, [done, parts, panelIds]);
  const shown = useMemo<PresentedResponse[]>(() => {
    if (done) return visible;
    const byId = new Map(visible.map(part => [part.id, part]));
    return parts.map(part => byId.get(part.id) ?? { ...part, content: "", thinking: "" });
  }, [done, parts, visible]);
  const workLine = (id: string, place: WorkStretch["place"]) => {
    const stretch = work?.stretches.find(item => item.at === id && item.place === place);
    if (!stretch) return null;
    const current = stretch === work!.tail ? parts.at(-1)! : null;
    return <WorkLine stretch={stretch} status={workStatus(stretch, current, current ? roundStatus(current, promptCost) : "")} />;
  };
  // A round folded into Run activity at the end of the turn can still be being read aloud; its Stop is on the answer.
  const answerId = answerPart(visible)?.id;
  // Regenerate stands with the answer's actions; a turn with no answer to carry it shows it in a row of its own, below.
  const turnActionsId = turnActionsPartId(visible);
  const folded = useMemo(() => [...history.filter(part => part.content.trim()).map(part => part.id), ...visible.filter(part => part.earlierVersion === "superseded").map(part => part.id)], [history, visible]);
  useEffect(() => { if (searchMessageId && history.some(part => part.id === searchMessageId && part.content.trim())) setHistoryOpen(true); }, [searchMessageId, history]);
  return <ChatArtifactContext.Provider value={artifactContext}>
    {shown.map(part => <Fragment key={part.id}>{workLine(part.id, "before")}
      {Boolean(part.content.trim() || part.earlierVersion || part.withdrawn || part.handoff || workLine(part.id, "after")) && <section className={part.content.trim() && !part.withdrawn ? "sp-bot-response" : undefined} data-bot-id={part.bot.id} data-response-id={part.id}
      data-message-id={part.content.trim() && !part.withdrawn ? part.id : undefined} data-review-revision={part.reviewRevision?.action} data-search-match={part.id === searchMessageId || undefined} tabIndex={part.id === searchMessageId ? -1 : undefined}>
      {/* Taken back mid-run. It is folded rather than removed, because it was on screen being read. */}
      {part.earlierVersion ? <EarlierAnswer part={part} searchMatch={part.id === searchMessageId} /> : part.withdrawn
        ? preserveUpdates ? <div className={styles.unconfirmed} data-response-status="not-final">
            <div className="sp-author"><BotAvatar bot={part.bot} /><strong>{part.bot.name}</strong></div>
            <p className={styles.corrected} role="note"><strong>Not accepted as final</strong> · {part.withdrawn}</p>
            <div className="sp-reply" lang={replyLanguage(part.content)}><ResponseText content={part.content} /></div>
            <div className="sp-message-actions"><CopyCodeButton content={part.content} label="Copy incomplete response" iconOnly /></div>
          </div> : <details className={styles.withdrawn}>
            <summary>Earlier answer withdrawn <span>· {part.withdrawn}</span></summary>
            <div className="sp-reply" lang={replyLanguage(part.content)}><ResponseText content={part.content} /></div>
          </details>
        : part.content.trim() && <>
        {(done || lastAuthor.has(part.id) || part.id === activeMessageId) && <div className="sp-author">
          <strong>{part.bot.name}</strong>
          {done && part.id === answerId && run?.status === "completed" && !!run.ended &&
            <time className="rs-completed" dateTime={new Date(run.ended).toISOString()}>
              {new Date(run.ended).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </time>}
          {!done && part.id === activeMessageId && <small>{roundStatus(part, promptCost)}</small>}
        </div>}
        {part.revisionLabel && <p className={styles.revision} data-review-revision-label role="note"><strong>{part.revisionLabel}</strong></p>}
        <div className={`sp-reply${!done && part.id === activeMessageId ? " streaming" : ""}`} lang={replyLanguage(part.content)}><ResponseText content={part.content} live={!done && part.id === activeMessageId} /></div>
        <div className="sp-message-actions">
          <CopyCodeButton content={part.content} label="Copy response" iconOnly />
          <SpeechPlayback id={part.id} covers={part.id === answerId ? folded : undefined} />
          {part.id === turnActionsId && regenerate}
        </div>
        {/* Non-Jev verification notes retain their existing presentation. */}
        {part.corrected && <p className={styles.corrected} role="note">{part.corrected}</p>}
      </>}
      {/* What was done after these words, in one line, while the run is working; the pairing comes from lib/client/chatTurns.ts.
          A finished turn shows them once for the whole turn instead (StepHistory, app/page.tsx), because by then the
          rounds that made them are themselves folded into the run history above. */}
      {workLine(part.id, "after")}
      {part.handoff && <div className="sp-handoff" role="status"><BotAvatar bot={part.handoff.from} /><span>{part.handoff.from.name} → {part.handoff.to.name}<small>{part.handoff.reason}</small></span><BotAvatar bot={part.handoff.to} />{onOpenBot && <button type="button" onClick={() => onOpenBot(part.handoff!.to.id)}>Open {part.handoff.to.name} task</button>}</div>}
    </section>}{panels.get(part.id)}</Fragment>)}
    {done && history.length > 0 && <details className={styles.history} aria-label="Run activity" open={historyOpen} onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>Run activity <span>· {history.length} {history.length === 1 ? "entry" : "entries"}</span></summary>
      {historyOpen && <ol className={styles.entries}>
        {history.map(part => <li key={part.id} data-bot-id={part.bot.id} data-message-id={part.content.trim() ? part.id : undefined}
          data-search-match={part.id === searchMessageId || undefined} tabIndex={part.id === searchMessageId ? -1 : undefined}>
          <header><strong>{part.bot.name}</strong><span>{part.content.trim() ? "Update" : "Thinking"}</span></header>
          {part.content.trim() && <><div className="sp-reply" lang={replyLanguage(part.content)}><ResponseText content={part.content} /></div><div className="sp-message-actions"><CopyCodeButton content={part.content} label="Copy update" iconOnly /></div></>}
          {part.thinking.trim() && <pre className={styles.thinking} aria-label={`${part.bot.name} thinking`}>{part.thinking}</pre>}
        </li>)}
      </ol>}
    </details>}
    {regenerate && !turnActionsId && <div className="sp-message-actions sp-regenerate">{regenerate}</div>}
  </ChatArtifactContext.Provider>;
}

/** A turn's replies render again only when its parts change (see ChatTurn in app/page.tsx). */
export default memo(TurnResponses);
