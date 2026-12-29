"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { UserQuestion } from "@/lib/agent/userQuestions";
import "./userQuestion.css";

type Props = {
  prompt: UserQuestion; botName: string; stopping: boolean; onAnswered: () => void;
};

export default function UserQuestionCard({ prompt, botName, stopping, onAnswered }: Props) {
  const { question, options, id, conversationId, runId } = prompt;
  const title = useId(), group = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false), [text, setText] = useState(""), [error, setError] = useState("");
  const disabled = busy || stopping;
  useEffect(() => {
    const focused = document.activeElement;
    if (focused === document.body || (focused instanceof HTMLTextAreaElement && !focused.value)) {
      group.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, []);
  async function submit(answer: number | string) {
    if (disabled) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/tool-approvals", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "answerQuestion", conversationId, runId, id, answer }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "Could not submit your answer.");
      onAnswered();
    } catch (cause) {
      setError((cause as Error).message); setBusy(false);
    }
  }
  return <section className="sp-question" aria-labelledby={title}>
    <header><span>{botName} needs your input</span>
      <small>{busy ? "Sending…" : "↑ ↓ Choose  ·  Enter to answer"}</small>
    </header>
    <strong id={title}>{question}</strong>
    <div role="group" aria-labelledby={title} ref={group} onKeyDown={event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault(); event.stopPropagation();
      const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
      const current = buttons.findIndex(button => button === document.activeElement);
      buttons[(current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>
      {options.map((option, index) => <button type="button" key={option} disabled={disabled} onClick={() => void submit(index)}>
        <span aria-hidden="true">{index + 1}</span>{option}
      </button>)}
    </div>
    <form onSubmit={event => { event.preventDefault(); if (text.trim()) void submit(text.trim()); }}>
      <input aria-label="Your own answer" placeholder="Or type your own answer" value={text} disabled={disabled}
        maxLength={2000} onChange={event => setText(event.target.value)} />
      <button disabled={disabled || !text.trim()}>Send answer</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}
