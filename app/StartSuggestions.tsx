"use client";

import type { RefObject } from "react";
import { START_SUGGESTIONS } from "@/lib/client/startSuggestions";

/**
 * Three ways to begin, under the message box of an empty chat and above its recent work. A press writes the opening
 * words into the box and puts the cursor there; nothing is sent. The page draws them while the chat has no turn and
 * the box is empty (suggestsStart), and disables them while a request is being routed.
 */
export default function StartSuggestions({ disabled, onPick, input }: {
  disabled: boolean; onPick: (text: string) => void; input: RefObject<HTMLTextAreaElement | null>;
}) {
  return <div className="sp-start-suggestions" role="group" aria-label="Start a conversation">
    {START_SUGGESTIONS.map(({ label, draft }) => <button key={label} type="button" disabled={disabled}
      onClick={() => { onPick(draft); input.current?.focus(); }}>{label}</button>)}
  </div>;
}
