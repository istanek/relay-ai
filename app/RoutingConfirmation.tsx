"use client";

import { useEffect, useRef } from "react";
import type { BotIdentity } from "@/lib/botTypes";
import type { RoutingDecision } from "@/lib/routingConfirmation";
import BotAvatar from "./BotAvatar";
import styles from "./routingConfirmation.module.css";

type Participant = { bot: BotIdentity; model: string; connection: string };
export type RoutingProposal = { current: Participant; target: Participant; reviewer?: Participant };

export default function RoutingConfirmation({ proposal, onDecide }: {
  proposal: RoutingProposal; onDecide: (decision: RoutingDecision) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const opener = document.activeElement as HTMLElement | null;
    node.showModal();
    return () => { node.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  const participant = (person: Participant, label: string) => <div className={styles.participant}>
    <BotAvatar bot={person.bot} />
    <div><small>{label}</small><strong>{person.bot.name}</strong><span>{person.model || "No model selected"}</span>{person.connection && <span>{person.connection}</span>}</div>
  </div>;
  return <dialog ref={dialog} className={styles.dialog} aria-label="Confirm task transfer" aria-describedby="routing-confirmation-description"
    onCancel={event => { event.preventDefault(); onDecide("cancel"); }}>
    <header><h2>{proposal.reviewer ? "Use this coding team?" : `Pass this task to ${proposal.target.bot.name}?`}</h2>
      <button type="button" className={styles.close} aria-label="Cancel transfer" onClick={() => onDecide("cancel")}>
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button></header>
    <p id="routing-confirmation-description">{proposal.reviewer ? `${proposal.reviewer.bot.name} coordinates the task and reviews the result. ${proposal.target.bot.name} implements it. The chat opens under ${proposal.target.bot.name}.` : "This teammate is suggested for your request."}</p>
    <div className={styles.options}>{participant(proposal.current, "Current bot")}{participant(proposal.target, proposal.reviewer ? "Implementation" : "Suggested bot")}</div>
    {proposal.reviewer && <div className={styles.reviewer}>{participant(proposal.reviewer, "Coordinator and review")}</div>}
    <footer><button type="button" onClick={() => onDecide("stay")}>Stay with {proposal.current.bot.name}</button>
      <button type="button" className={styles.transfer} onClick={() => onDecide("transfer")}>{proposal.reviewer ? `Use ${proposal.reviewer.bot.name} + ${proposal.target.bot.name}` : `Transfer to ${proposal.target.bot.name}`}</button></footer>
  </dialog>;
}
