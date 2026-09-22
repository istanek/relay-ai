"use client";

import { useState } from "react";
import Markdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { presentResponses, type ResponsePart } from "@/lib/responsePresentation";
import BotAvatar from "./BotAvatar";
import CodeBlock from "./CodeBlock";
import { CopyCodeButton } from "./CodeReview";
import styles from "./turnResponses.module.css";

function ResponseText({ content }: { content: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{ pre: CodeBlock }}>{content}</Markdown>;
}

export default function TurnResponses({ parts, done, onOpenBot }: { parts: ResponsePart[]; done: boolean; onOpenBot?: (botId: string) => void }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const { visible, history, activeMessageId } = presentResponses(parts);
  return <>
    {visible.map(part => <section key={part.id} className={part.content.trim() ? "sp-bot-response" : undefined} data-bot-id={part.bot.id}>
      {part.content.trim() && <>
        <div className="sp-author"><BotAvatar bot={part.bot} /><strong>{part.bot.name}</strong>{!done && part.id === activeMessageId && <small>Working</small>}</div>
        <div className={`sp-reply${!done && part.id === activeMessageId ? " streaming" : ""}`}><ResponseText content={part.content} /></div>
        <div className="sp-message-actions"><CopyCodeButton content={part.content} label="Copy response" /></div>
      </>}
      {part.handoff && <div className="sp-handoff" role="status"><BotAvatar bot={part.handoff.from} /><span>{part.handoff.from.name} → {part.handoff.to.name}<small>{part.handoff.reason}</small></span><BotAvatar bot={part.handoff.to} />{onOpenBot && <button type="button" onClick={() => onOpenBot(part.handoff!.to.id)}>Open {part.handoff.to.name} task</button>}</div>}
    </section>)}
    {history.length > 0 && <details className={styles.history} aria-label="Run activity" open={historyOpen} onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>Run activity <span>· {history.length} {history.length === 1 ? "entry" : "entries"}</span></summary>
      {historyOpen && <ol className={styles.entries}>
        {history.map(part => <li key={part.id} data-bot-id={part.bot.id}>
          <header><strong>{part.bot.name}</strong><span>{part.content.trim() ? "Update" : "Thinking"}</span></header>
          {part.content.trim() && <><div className="sp-reply"><ResponseText content={part.content} /></div><div className="sp-message-actions"><CopyCodeButton content={part.content} label="Copy update" /></div></>}
          {part.thinking.trim() && <pre className={styles.thinking} aria-label={`${part.bot.name} thinking`}>{part.thinking}</pre>}
        </li>)}
      </ol>}
    </details>}
  </>;
}
