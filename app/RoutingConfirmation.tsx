"use client";

import { useEffect, useRef } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import type { RoutingDecision } from "@/lib/client/routingConfirmation";
import BotAvatar from "./BotAvatar";
import styles from "./routingConfirmation.module.css";

type Participant = { bot: BotIdentity; model: string; connection: string };
export type RoutingProposal = { current: Participant; target: Participant; reviewer?: Participant; existingContext?: boolean };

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
  // The bots' own names, as each user named them; a coding proposal has a reviewer, a plain transfer does not.
  const current = proposal.current.bot.name, target = proposal.target.bot.name, reviewer = proposal.reviewer?.bot.name;
  const text = reviewer ? {
    label: "Choose who writes the code", title: "Who writes the code?",
    description: `${current} writes it alone, or ${target} writes it and ${reviewer} reviews and verifies it. `
      + `Either way, other teammates can still help with images, texts and reviews. The chat stays with ${current}.`,
    stay: `${current} writes it`, transfer: `${target} writes it, ${reviewer} reviews`, targetRole: "Coding teammate",
  } : {
    label: "Confirm task transfer", title: `Pass this task to ${target}?`, description: "Jev recommends this teammate for your request.",
    stay: `Stay with ${current}`, transfer: `Transfer to ${target}`, targetRole: "Suggested bot",
  };
  return <dialog ref={dialog} className={styles.dialog} aria-label={text.label} aria-describedby="routing-confirmation-description"
    onCancel={event => { event.preventDefault(); onDecide("cancel"); }}>
    <header><h2>{text.title}</h2>
      <button type="button" className={styles.close} aria-label="Cancel transfer" onClick={() => onDecide("cancel")}>
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button></header>
    <p id="routing-confirmation-description">{text.description}</p>
    {proposal.existingContext && <p>The coordinator keeps this conversation and uses its context to brief the coding teammate.</p>}
    <div className={styles.options}>{participant(proposal.current, "Current bot")}{participant(proposal.target, text.targetRole)}</div>
    {proposal.reviewer && <div className={styles.reviewer}>{participant(proposal.reviewer, "Reviews the code")}</div>}
    <footer><button type="button" onClick={() => onDecide("stay")}>{text.stay}</button>
      <button type="button" className={styles.transfer} onClick={() => onDecide("transfer")}>{text.transfer}</button></footer>
  </dialog>;
}
