/**
 * What a llama.cpp chat template does with the reasoning fields a request can carry, read from its source (/props
 * chat_template). Pure, so the model menu can say what a local model really gets.
 *
 * llama-server always hands the template an enable_thinking value, and its own default is on for any template that can
 * think, so `switch` records the template author's default: what Auto keeps (Laguna-XS-2.1 thinks only when asked).
 * Qwen3.8 accepts only the reasoning_effort values it names and raises an exception for any other, which llama-server
 * answers with a 500; `effort.values` lets a level map to one of them.
 */
export type TemplateReasoning = {
  /** Whether the template thinks when enable_thinking is left out; absent: it has no such switch. */
  switch?: "on" | "off";
  /** The template reads reasoning_effort; `values` are the ones it names, lowest first (none: it takes any value). */
  effort?: { values: string[] };
  /** It thinks at all: a switch, an effort, or reasoning in its turns. A template without (Qwen3-Coder-Next) never does. */
  thinks: boolean;
};

/** Effort names templates use, by depth; "none" is llama-server's own word for thinking off. */
export const EFFORT_RANK: Record<string, number> = { none: 0, minimal: 0.5, low: 1, medium: 2, high: 3, xhigh: 4, max: 4 };

/** The author's default, from the forms templates use; anything else is treated as on, as before this was read. */
function switchDefault(source: string): TemplateReasoning["switch"] {
  if (!/\benable_thinking\b/.test(source)) return undefined;
  const value = (pattern: RegExp) => pattern.exec(source)?.[1]?.toLowerCase();
  // enable_thinking | default(false) (Laguna); `enable_thinking if enable_thinking is defined else false`;
  // `{% if enable_thinking is not defined %}{% set enable_thinking = false %}`.
  const stated = value(/\benable_thinking\s*\|\s*default\(\s*(true|false)\s*\)/i)
    ?? value(/\benable_thinking\s+if\s+enable_thinking\s+is\s+defined\s+else\s+(true|false)\b/i)
    ?? value(/\benable_thinking\s+is\s+(?:undefined|not\s+defined)\s*-?%\}\s*\{%-?\s*set\s+enable_thinking\s*=\s*(true|false)\b/i);
  if (stated) return stated === "true" ? "on" : "off";
  // Thinks unless told not to: "is undefined or …" (Qwen3.8), "is defined and … is false" (Qwen3), "is defined and not …" (GLM).
  if (/\benable_thinking\s+is\s+(?:undefined|not\s+defined)\s+or\b/i.test(source)) return "on";
  if (/\benable_thinking\s+is\s+defined\s+and\s+(?:not\s+enable_thinking\b|enable_thinking\s+(?:is\s+false|==\s*false)\b)/i.test(source)) return "on";
  // Thinks only when asked: "is defined and enable_thinking" (is true, == true or bare).
  if (/\benable_thinking\s+is\s+defined\s+and\s+enable_thinking\b/i.test(source)) return "off";
  return "on";
}

// A template is the same text for as long as its model is loaded; discovery and the model menu read it again and again.
const parsed = new Map<string, TemplateReasoning>();

export function templateReasoning(template: unknown): TemplateReasoning | undefined {
  if (typeof template !== "string" || !template.trim()) return undefined;
  const known = parsed.get(template);
  if (known) return known;
  const source = template.replace(/\{#[\s\S]*?#\}/g, " ");
  const names = new Set<string>();
  const add = (value: string) => { if (Object.hasOwn(EFFORT_RANK, value.toLowerCase())) names.add(value.toLowerCase()); };
  // `resolved_reasoning_effort not in ('xhigh', 'medium', 'low')`, `reasoning_effort == "high"`, `reasoning_effort|default('xhigh')`.
  for (const match of source.matchAll(/\w*reasoning_effort\w*\s+(?:not\s+)?in\s*[(\[]([^)\]]{0,200})[)\]]/g)) for (const item of match[1].matchAll(/['"]([\w-]{1,16})['"]/g)) add(item[1]);
  for (const match of source.matchAll(/\w*reasoning_effort\w*\s*[!=]=\s*['"]([\w-]{1,16})['"]/g)) add(match[1]);
  for (const match of source.matchAll(/\w*reasoning_effort\s*\|\s*default\(\s*['"]([\w-]{1,16})['"]/g)) add(match[1]);
  const switchState = switchDefault(source), readsEffort = /reasoning_effort/.test(source);
  const result: TemplateReasoning = {
    ...(switchState ? { switch: switchState } : {}),
    ...(readsEffort ? { effort: { values: [...names].sort((a, b) => EFFORT_RANK[a] - EFFORT_RANK[b]) } } : {}),
    thinks: Boolean(switchState) || readsEffort || /reasoning_content|message\.(?:reasoning|thinking)\b|<think>|<\|channel\|>/.test(source),
  };
  if (parsed.size >= 32) parsed.delete(parsed.keys().next().value!);
  parsed.set(template, result);
  return result;
}
