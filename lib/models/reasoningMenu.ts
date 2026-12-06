import { enforcedThinkingLimit } from "./reasoning";
import { budgetLevels, effectiveChoice, fallbackThinking, reasoningFamily, resolveReasoning, THINKING_BUDGET, type ModelReasoningChoice, type ReasoningChoice, type ReasoningFamily, type ReasoningRequest, type ThinkingLevels } from "./reasoning";
import type { TemplateReasoning } from "./templateReasoning";

/**
 * What the model menu's Reasoning control offers for the selected model, and what that model really gets: the short
 * marker the collapsed menu shows when it does not think at its own default depth, and a note when the choice cannot be
 * done as asked. Both come from the resolution a run uses (lib/models/reasoning.ts), with what the server reported about the
 * model. Pure, so the menu and its tests share it; the choice itself is saved with the UI preferences and resolved per
 * run in lib/models/modelReasoning.ts.
 */
export type ReasoningOption = { value: "" | ModelReasoningChoice; label: string };
/** value "" is the connection's setting; anything else is the model's own choice. */
export type ReasoningMenu = { value: "" | ModelReasoningChoice; options: ReasoningOption[]; disabled: boolean; note: string; marker: string };
/** What the server knows about one model's thinking: Ollama's levels, a llama.cpp server's chat template, and whether that
 * server caps thinking per request (budget: Low and Medium send a thinking budget, lib/models/reasoning.ts). */
export type ModelThinking = { levels?: ThinkingLevels; template?: TemplateReasoning; budget?: boolean };
/** thinkingOff: LLM_ENABLE_THINKING=false, under which Auto is Off. thinking: per model, where known. */
export type ReasoningConnection = { type: string; baseUrl?: string; reasoning?: ReasoningChoice; localServer?: boolean; thinkingOff?: boolean; thinking?: Record<string, ModelThinking> };

export const ANTHROPIC_REASONING_NOTE = "Extended thinking for Claude is not supported in this app yet.";
const NAMES: Record<ModelReasoningChoice, string> = { auto: "Auto", on: "On", off: "Off", low: "Low", medium: "Medium", high: "High", max: "Max" };
const LEVELS: ReasoningOption[] = [{ value: "auto", label: "Auto" }, { value: "off", label: "Off (fastest)" }, { value: "low", label: "Low" },
  { value: "medium", label: "Medium" }, { value: "high", label: "High" }, { value: "max", label: "Max (slowest)" }];
// llama.cpp chat templates switch thinking with enable_thinking; levels differ per template or do nothing (lib/models/reasoning.ts).
const SWITCH: ReasoningOption[] = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];
// A llama-server that caps thinking per request makes levels real for any template that thinks: Low and Medium are budgets,
// High the model's own depth without one, so there is no Max.
const BUDGETS: ReasoningOption[] = [{ value: "off", label: "Off (fastest)" }, { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }];
const isLevel = (choice: ModelReasoningChoice): choice is "low" | "medium" | "high" | "max" => ["low", "medium", "high", "max"].includes(choice);
const tokens = (count: number) => count.toLocaleString("en-US");
/** What a budget level means, for the note under the choice. */
export const budgetNote = (budget: number) => `Thinking stops after ${tokens(budget)} tokens, then the model answers.`;
/** Low and Medium on a server that cannot cap thinking itself (enforcedThinkingLimit in ./reasoning). */
export const enforcedNote = (limit: number) =>
  `The app ends a request whose thinking passes ${tokens(limit)} tokens and asks again from that thought, without more thinking.`;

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
  // Thinking budgets make Low, Medium and High real on any template that thinks: the marker names the level, and the note
  // says where a budget stops the thinking (High has none).
  if (budgetLevels(request) && wire.kind === "template" && wire.enable && (choice === "low" || choice === "medium" || choice === "high"))
    return { marker: `${choice} reasoning`, note: wire.budget ? budgetNote(wire.budget) : "" };
  // A server that cannot cap thinking itself: Low and Medium are a limit the app enforces, whatever the template reads.
  const enforced = wire.kind === "template" && wire.enable ? enforcedThinkingLimit(request) : undefined;
  if (enforced) return { marker: `${choice} reasoning`, note: enforcedNote(enforced) };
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
  const family = menuFamily(connection, model), facts = connection.thinking?.[model], ollama = family === "ollama" || family === "ollama-native";
  // The app's llama-server offers thinking budgets for a model whose template thinks, when it caps thinking per request;
  // otherwise On and Off, as templates only switch thinking.
  const budgets = Boolean(connection.localServer && facts?.template?.thinks) && budgetLevels({ family, budget: facts?.budget, template: facts?.template });
  const options: ReasoningOption[] = [{ value: "", label: `Connection setting (${NAMES[inherited]})` }, ...(connection.localServer ? budgets ? BUDGETS : SWITCH : LEVELS)];
  // A saved choice this list does not offer (the connection changed role) stays visible instead of reading as another.
  if (own && !options.some(option => option.value === own)) options.push({ value: own, label: NAMES[own] });
  const outcome = reasoningOutcome({ choice: own ?? inherited, legacyEnable: !connection.thinkingOff, family, model, thinking: ollama ? facts?.levels ?? fallbackThinking(model) : undefined,
    template: family === "llama" ? facts?.template : undefined, budget: family === "llama" && Boolean(facts?.budget) }, { switchOption: Boolean(connection.localServer) && !budgets });
  return { value: own ?? "", options, disabled: false, note: outcome.note, marker: outcome.marker };
}

/**
 * Settings > Connections > Reasoning: the levels a connection offers and what they mean. The app's llama-server, while it
 * serves a thinking model and caps thinking per request, offers Low, Medium and High as thinking budgets and no Max;
 * a saved Max stays visible. `thinking` is the catalog's, for the models the connection serves now.
 */
export function connectionReasoningOptions(connection: Pick<ReasoningConnection, "type" | "localServer" | "thinking">, saved?: ReasoningChoice): { options: ReasoningOption[]; note: string } {
  const all: ReasoningOption[] = [{ value: "auto", label: "Auto (recommended)" }, ...LEVELS.slice(1)];
  const budgets = connection.type === "openai" && connection.localServer && Object.values(connection.thinking ?? {}).some(facts => facts.budget && facts.template?.thinks);
  if (connection.type === "anthropic") return { options: all, note: ANTHROPIC_REASONING_NOTE };
  if (!budgets) return { options: all, note: "Auto keeps each model's own depth, but Ollama models that default to Max run at High. A level a model lacks uses its nearest one; some models cannot turn thinking off. "
    + (connection.type === "openai" ? "On a server of your own that cannot cap thinking itself, Low and Medium end a request whose thinking passes "
      + `${tokens(THINKING_BUDGET.low)} or ${tokens(THINKING_BUDGET.medium)} tokens and ask again from that thought, without more thinking. ` : "")
    + "Recovery after an output limit and closing summaries use low reasoning. The model menu can override this setting for each model." };
  return { options: all.filter(option => option.value !== "max" || saved === "max"),
    note: `Low and Medium stop the local model's thinking after ${tokens(THINKING_BUDGET.low)} and ${tokens(THINKING_BUDGET.medium)} tokens, then it answers; High thinks as long as the model wants. Auto keeps the model's own default. Recovery after an output limit and closing summaries switch thinking off. The model menu can override this setting for each model.` };
}

// The Reasoning level a run started at (lib/models/reasoning.ts recordedLevel), as the Local models card names it.
const RECORDED: Record<string, string> = { default: "the model's default reasoning", on: "thinking on", off: "thinking off", low: "Low reasoning",
  medium: "Medium reasoning", high: "High reasoning", max: "Max reasoning" };
const atLevel = (level: string) => level === "on" || level === "off" ? `with ${RECORDED[level]}` : `at ${RECORDED[level] ?? `${level} reasoning`}`;
/**
 * What the Local models card's speed medians are (lib/agent/diagnostics.ts modelSpeed): "median of 3 runs at Low reasoning";
 * while none ran at the level the next run starts at, the level of the runs it has, or that they mix levels, and that
 * level. A thinking budget changes every figure, so the card never shows one level's speed as another's.
 */
export function speedBasis(speed: { runs: number; level: string | null; mixed: boolean; next: string }): string {
  const runs = `median of ${speed.runs} ${speed.runs === 1 ? "run" : "runs"}`;
  if (speed.level === null && !speed.mixed) return `${runs} before Reasoning levels were recorded`;
  return `${runs} ${speed.level === null ? "across Reasoning levels" : atLevel(speed.level)}${speed.level === speed.next ? "" : ` · none yet ${atLevel(speed.next)}`}`;
}
