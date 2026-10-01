import { effectiveChoice, fallbackThinking, reasoningFamily, resolveReasoning, type ModelReasoningChoice, type ReasoningChoice, type ReasoningFamily, type ReasoningRequest, type ThinkingLevels } from "./reasoning";
import type { TemplateReasoning } from "./templateReasoning";

/**
 * What the model menu's Reasoning control offers for the selected model, and what that model really gets: the short
 * marker the collapsed menu shows when it does not think at its own default depth, and a note when the choice cannot be
 * done as asked. Both come from the resolution a run uses (lib/reasoning.ts), with what the server reported about the
 * model. Pure, so the menu and its tests share it; the choice itself is saved with the UI preferences and resolved per
 * run in lib/modelReasoning.ts.
 */
export type ReasoningOption = { value: "" | ModelReasoningChoice; label: string };
/** value "" is the connection's setting; anything else is the model's own choice. */
export type ReasoningMenu = { value: "" | ModelReasoningChoice; options: ReasoningOption[]; disabled: boolean; note: string; marker: string };
/** What the server knows about one model's thinking: Ollama's levels, a llama.cpp server's chat template. */
export type ModelThinking = { levels?: ThinkingLevels; template?: TemplateReasoning };
/** thinkingOff: LLM_ENABLE_THINKING=false, under which Auto is Off. thinking: per model, where known. */
export type ReasoningConnection = { type: string; baseUrl?: string; reasoning?: ReasoningChoice; localServer?: boolean; thinkingOff?: boolean; thinking?: Record<string, ModelThinking> };

export const ANTHROPIC_REASONING_NOTE = "Extended thinking for Claude is not supported in this app yet.";
const NAMES: Record<ModelReasoningChoice, string> = { auto: "Auto", on: "On", off: "Off", low: "Low", medium: "Medium", high: "High", max: "Max" };
const LEVELS: ReasoningOption[] = [{ value: "auto", label: "Auto" }, { value: "off", label: "Off (fastest)" }, { value: "low", label: "Low" },
  { value: "medium", label: "Medium" }, { value: "high", label: "High" }, { value: "max", label: "Max (slowest)" }];
// llama.cpp chat templates switch thinking with enable_thinking; levels differ per template or do nothing (lib/reasoning.ts).
const SWITCH: ReasoningOption[] = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];
const isLevel = (choice: ModelReasoningChoice): choice is "low" | "medium" | "high" | "max" => ["low", "medium", "high", "max"].includes(choice);

/** The family a run would use; the menu cannot tell native Ollama from its OpenAI-compatible side, which share levels. */
function menuFamily(connection: ReasoningConnection, model: string): ReasoningFamily {
  try { if (connection.baseUrl) return reasoningFamily({ type: connection.type as "ollama" | "openai" | "anthropic", baseUrl: connection.baseUrl }, model); }
  catch { /* An address that does not parse goes by its type. */ }
  return connection.type === "anthropic" ? "anthropic" : connection.type === "ollama" ? "ollama" : "llama";
}

/**
 * What a model really gets under a choice: "thinking off", "<level> reasoning" for the level it is sent, "thinking on" for a
 * template that does not think by default, or nothing at its own depth; and a note when the choice is not done as asked:
 * a model or connection that cannot turn thinking off, a template that thinks only when asked, a level the model lacks.
 * switchOption: the menu offers On (the app's local llama.cpp server) instead of levels.
 */
export function reasoningOutcome(request: ReasoningRequest, { switchOption = false } = {}): { marker: string; note: string } {
  const resolved = resolveReasoning(request), { wire } = resolved, { family, template } = request, choice = effectiveChoice(request);
  if (wire.kind === "disabled") return { marker: "", note: "" };
  if (family === "llama" && template && !template.thinks) return { marker: "", note: "This model does not think, so Reasoning changes nothing." };
  // A template that never reads reasoning_effort ignores a level: it only thinks or not.
  const levelless = family === "llama" && Boolean(template) && !template?.effort;
  // The level the request names, if any; "none" and false switch thinking off, and so does a template's own switch.
  const named = wire.kind === "effort" ? wire.value : wire.kind === "think" && typeof wire.value === "string" ? wire.value : wire.kind === "template" && !levelless ? wire.effort : undefined;
  const stops = named === "none" || (wire.kind === "think" && wire.value === false) || (wire.kind === "template" && !wire.enable && !wire.effort && (!template || Boolean(template.switch)));
  const marker = stops ? "thinking off" : named ? `${named} reasoning` : wire.kind === "template" && wire.enable && template?.switch === "off" ? "thinking on" : "";
  let note = "";
  if (choice === "off" && !stops) note = named ? `This model cannot turn thinking off; Off uses its lowest level, ${named}.`
    : wire.kind === "default" ? "This connection has no thinking switch: Off sends nothing, so the model keeps its default." : "This model cannot turn thinking off.";
  else if (choice === "auto" && family === "llama" && template?.switch === "off") note = `This model thinks only when asked, so Auto keeps thinking off. Choose ${switchOption ? "On" : "a level"} to think.`;
  else if (isLevel(choice) && levelless) note = `This model has no reasoning levels: ${NAMES[choice]} only asks it to think.`;
  else if (isLevel(choice) && resolved.note && named && named !== choice && !(choice === "max" && named === "xhigh")) note = `This model has no ${NAMES[choice]} level; it uses ${named}.`;
  else if (choice === "auto" && resolved.level === "high") note = "Auto runs this model at High instead of its default Max.";
  return { marker, note };
}

export function reasoningMenu(connection: ReasoningConnection, own: ModelReasoningChoice | undefined, model = ""): ReasoningMenu {
  // Claude runs without extended thinking in this app, whatever is chosen.
  if (connection.type === "anthropic") return { value: "", options: [{ value: "", label: "Off" }], disabled: true, note: ANTHROPIC_REASONING_NOTE, marker: "" };
  const inherited = connection.reasoning ?? "auto";
  const options: ReasoningOption[] = [{ value: "", label: `Connection setting (${NAMES[inherited]})` }, ...(connection.localServer ? SWITCH : LEVELS)];
  // A saved choice this list does not offer (the connection changed role) stays visible instead of reading as another.
  if (own && !options.some(option => option.value === own)) options.push({ value: own, label: NAMES[own] });
  const family = menuFamily(connection, model), facts = connection.thinking?.[model], ollama = family === "ollama" || family === "ollama-native";
  const outcome = reasoningOutcome({ choice: own ?? inherited, legacyEnable: !connection.thinkingOff, family, model, thinking: ollama ? facts?.levels ?? fallbackThinking(model) : undefined,
    template: family === "llama" ? facts?.template : undefined }, { switchOption: Boolean(connection.localServer) });
  return { value: own ?? "", options, disabled: false, note: outcome.note, marker: outcome.marker };
}
