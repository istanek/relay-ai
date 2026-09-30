import type { ModelReasoningChoice, ReasoningChoice } from "./reasoning";

/**
 * What the model menu's Reasoning control offers for the selected model, and the short marker the collapsed menu shows
 * when that model does not think at its default depth. Pure, so the menu and its tests share it; the choice itself is
 * saved with the UI preferences and resolved per run in lib/modelReasoning.ts.
 */
export type ReasoningOption = { value: "" | ModelReasoningChoice; label: string };
/** value "" is the connection's setting; anything else is the model's own choice. */
export type ReasoningMenu = { value: "" | ModelReasoningChoice; options: ReasoningOption[]; disabled: boolean; note: string; marker: string };
export type ReasoningConnection = { type: string; reasoning?: ReasoningChoice; localServer?: boolean };

export const ANTHROPIC_REASONING_NOTE = "Extended thinking for Claude is not supported in this app yet.";
const NAMES: Record<ModelReasoningChoice, string> = { auto: "Auto", on: "On", off: "Off", low: "Low", medium: "Medium", high: "High", max: "Max" };
const LEVELS: ReasoningOption[] = [{ value: "auto", label: "Auto" }, { value: "off", label: "Off (fastest)" }, { value: "low", label: "Low" },
  { value: "medium", label: "Medium" }, { value: "high", label: "High" }, { value: "max", label: "Max (slowest)" }];
// llama.cpp chat templates switch thinking with enable_thinking; levels differ per template or do nothing (lib/reasoning.ts).
const SWITCH: ReasoningOption[] = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];

/** Auto and On keep the model's default depth and need no marker. */
export function reasoningMarker(choice: ModelReasoningChoice | undefined): string {
  if (choice === "off") return "thinking off";
  return choice === "low" || choice === "medium" || choice === "high" || choice === "max" ? `${choice} reasoning` : "";
}

export function reasoningMenu(connection: ReasoningConnection, own: ModelReasoningChoice | undefined): ReasoningMenu {
  // Claude runs without extended thinking in this app, whatever is chosen.
  if (connection.type === "anthropic") return { value: "", options: [{ value: "", label: "Off" }], disabled: true, note: ANTHROPIC_REASONING_NOTE, marker: "" };
  const inherited = connection.reasoning ?? "auto";
  const options: ReasoningOption[] = [{ value: "", label: `Connection setting (${NAMES[inherited]})` }, ...(connection.localServer ? SWITCH : LEVELS)];
  // A saved choice this list does not offer (the connection changed role) stays visible instead of reading as another.
  if (own && !options.some(option => option.value === own)) options.push({ value: own, label: NAMES[own] });
  return { value: own ?? "", options, disabled: false, note: "", marker: reasoningMarker(own ?? inherited) };
}
