"use client";
import { useMemo, useRef, useState } from "react";
import type { ChatCommandRejected } from "@/lib/client/conversationClient";

/**
 * Continue refused because the task's connection does not offer its model (app/api/chat/route.ts "model_not_offered"):
 * the models that connection does offer, and the other connections that offer the model. The choice applies to the next
 * Continue only; nothing saved on the bot or the task changes.
 */
type Connection = { id: string; label: string };
export type ModelChoiceOffer = { brief: string; endpoint: string; model: string; available: string[]; alternatives: Connection[] };
type Choice = { endpoint?: string; model: string };

function offerFrom(brief: string, details: Record<string, unknown>): ModelChoiceOffer {
  const alternatives = Array.isArray(details.alternatives) ? details.alternatives.filter(item => typeof item?.id === "string") : [];
  return { brief, endpoint: String(details.endpoint ?? ""), model: String(details.model ?? ""),
    available: Array.isArray(details.available) ? details.available.map(String) : [],
    alternatives: alternatives.map(item => ({ id: String(item.id), label: String(item.label ?? item.id) })) };
}

/** The offer, and stable actions: read a refusal, choose, and take the choice into the next Continue's request body. */
export function useModelChoice() {
  const [offer, setOffer] = useState<ModelChoiceOffer | null>(null);
  const chosen = useRef<Choice | null>(null);
  const actions = useMemo(() => ({
    refused(error: ChatCommandRejected, resuming: boolean, brief: string) {
      setOffer(error.code === "model_not_offered" && resuming ? offerFrom(brief, error.details) : null);
    },
    choose(choice: Choice) { chosen.current = choice; setOffer(null); },
    dismiss() { setOffer(null); },
    /** The request fields of the choice for this Continue, once. */
    take(resuming: boolean): { continueEndpoint?: string; continueModel?: string } {
      const choice = chosen.current; chosen.current = null;
      return resuming && choice ? { continueEndpoint: choice.endpoint, continueModel: choice.model } : {};
    },
  }), []);
  return { offer, actions };
}

type PanelProps = { choice: ReturnType<typeof useModelChoice>; connections?: Connection[] | null; hidden?: boolean; onContinue: (brief?: string) => void };
export function ModelChoicePanel({ choice, connections, hidden, onContinue }: PanelProps) {
  const { offer, actions } = choice;
  if (!offer || hidden) return null;
  const pick = (next: Choice) => { actions.choose(next); onContinue(offer.brief || undefined); };
  const here = connections?.find(item => item.id === offer.endpoint)?.label ?? offer.endpoint;
  return <div className="sp-model-choice" role="group" aria-label="Choose another model for this task">
    <p>Continue with another model. This task&apos;s criteria, usage and history stay, and the bot&apos;s own setting is not changed.</p>
    {offer.alternatives.map(item => <button type="button" key={`connection-${item.id}`} onClick={() => pick({ endpoint: item.id, model: offer.model })}>
      {offer.model} on {item.label}</button>)}
    {offer.available.slice(0, 12).map(id => <button type="button" key={`model-${id}`} onClick={() => pick({ endpoint: offer.endpoint, model: id })}>
      {id} on {here}</button>)}
    <button type="button" onClick={actions.dismiss}>Not now</button>
  </div>;
}
