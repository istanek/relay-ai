/**
 * The parts of real llama.cpp chat templates that decide thinking, as /props reports them (whitespace and the rest of each
 * template trimmed; the full templates of the owner's GGUFs parse to the same facts). Shared by the template tests, the
 * model-menu tests and scripts/ui-model-reasoning.mjs.
 */

/** Laguna-XS-2.1 (Poolside): thinks only when asked; past turns keep their reasoning while it thinks. */
export const LAGUNA_TEMPLATE = `{#- Iteration on laguna_glm_thinking_v8/chat_template.jinja -#}
{{- "〈|EOS|〉" -}}
{%- set enable_thinking = enable_thinking | default(false) -%}
{%- set add_generation_prompt = add_generation_prompt | default(false) -%}
{%- for message in messages -%}
  {%- if message.role == "assistant" -%}
      {%- set reasoning_content = '' -%}
      {%- if message.reasoning_content is string -%}{%- set reasoning_content = message.reasoning_content -%}{%- endif -%}
      {%- if enable_thinking -%}{{- '<think>' + reasoning_content + '</think>' -}}{%- else -%}{{- '</think>' -}}{%- endif -%}
  {%- endif -%}
{%- endfor -%}
{%- if add_generation_prompt -%}{{- "<assistant>" -}}{%- if enable_thinking -%}{{- '<think>' -}}{%- else -%}{{- '</think>' -}}{%- endif -%}{%- endif -%}`;

/** Qwen3.8-27B (and ThinkingCap): thinks unless told not to, and accepts only the efforts it names. */
export const QWEN38_TEMPLATE = `{%- set reasoning_instructions = '' %}
{%- if enable_thinking is undefined or enable_thinking is true %}
    {%- set resolved_reasoning_effort = reasoning_effort|default('xhigh') %}
    {%- if resolved_reasoning_effort not in ('xhigh', 'medium', 'low') %}
        {{- raise_exception('Unexpected reasoning effort ' ~ reasoning_effort ~ '. Supported types are xhigh (default), medium, and low.') }}
    {%- endif %}
    {%- if resolved_reasoning_effort == 'xhigh' %}
        {%- set reasoning_instructions = 'Reasoning effort is set to xhigh. Please think carefully through the task.' %}
    {%- elif resolved_reasoning_effort == 'low' %}
        {%- set reasoning_instructions = 'Reasoning effort is set to low. Keep your thinking brief and focused.' %}
    {%- endif %}
{%- endif %}
{%- if preserve_thinking is undefined or preserve_thinking is true or loop.index0 > ns.last_query_index %}
    {{- '<|im_start|>' + message.role + '\\n<think>\\n' + reasoning_content + '\\n</think>\\n\\n' + content }}
{%- endif %}
{%- if add_generation_prompt %}
    {{- '<|im_start|>assistant\\n' }}
    {%- if enable_thinking is defined and enable_thinking is false %}{{- '<think>\\n\\n</think>\\n\\n' }}{%- else %}{{- '<think>\\n' }}{%- endif %}
{%- endif %}`;

/** Qwen3-Coder-Next: no thinking at all. */
export const CODER_NEXT_TEMPLATE = `{%- if messages[0]["role"] == "system" %}{%- set system_message = messages[0]["content"] %}{%- endif %}
{%- if tools is iterable and tools | length > 0 %}{{- "\\n\\n# Tools\\n\\nYou have access to the following functions:\\n\\n<tools>" }}{%- endif %}
{%- if add_generation_prompt %}{{- '<|im_start|>assistant\\n' }}{%- endif %}`;

/** gpt-oss: always thinks, at the effort it is given (medium by default), and has no enable_thinking. */
export const GPT_OSS_TEMPLATE = `{%- if reasoning_effort is not defined %}{%- set reasoning_effort = "medium" %}{%- endif %}
{{- "Reasoning: " + reasoning_effort + "\\n\\n" }}
{%- if message.thinking %}{{- "<|channel|>analysis<|message|>" + message.thinking + "<|end|>" }}{%- endif %}`;

/** The error Qwen3.8's template raises for an effort it does not name, as llama-server returns it (HTTP 500). */
export const qwen38EffortError = effort => JSON.stringify({ error: { code: 500, message: `Unexpected reasoning effort ${effort}. Supported types are xhigh (default), medium, and low.`, type: "server_error" } });
