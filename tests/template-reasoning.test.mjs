import test from "node:test";
import assert from "node:assert/strict";
import { templateReasoning } from "../lib/templateReasoning.ts";
import { reasoningLabel, resolveReasoning } from "../lib/reasoning.ts";
import { CODER_NEXT_TEMPLATE, GPT_OSS_TEMPLATE, LAGUNA_TEMPLATE, QWEN38_TEMPLATE } from "./fixtures/chat-templates.mjs";

/**
 * A llama.cpp chat template read from its source (lib/templateReasoning.ts): whether its author's default thinks, which
 * reasoning_effort values it names, and whether it thinks at all; and what each Reasoning choice then sends (lib/reasoning.ts).
 */
const LAGUNA = templateReasoning(LAGUNA_TEMPLATE), QWEN38 = templateReasoning(QWEN38_TEMPLATE), CODER = templateReasoning(CODER_NEXT_TEMPLATE), GPT_OSS = templateReasoning(GPT_OSS_TEMPLATE);
const wire = (template, choice, extra = {}) => reasoningLabel(resolveReasoning({ choice, legacyEnable: true, family: "llama", model: "local", template, ...extra }).wire);

test("templates are read the way their authors wrote the switch and the efforts", () => {
  assert.deepEqual(LAGUNA, { switch: "off", thinks: true }, "Laguna thinks only when asked");
  assert.deepEqual(QWEN38, { switch: "on", effort: { values: ["low", "medium", "xhigh"] }, thinks: true }, "Qwen3.8 names its efforts, lowest first");
  assert.deepEqual(CODER, { thinks: false }, "Qwen3-Coder-Next never thinks");
  assert.deepEqual(GPT_OSS, { effort: { values: [] }, thinks: true }, "gpt-oss takes any effort and has no switch");
  const forms = {
    "{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>{%- endif %}": "on", // Qwen3
    "{%- if enable_thinking is defined and not enable_thinking -%}/nothink{%- endif -%}": "on", // GLM
    "{%- set enable_thinking = enable_thinking if enable_thinking is defined else false %}": "off",
    "{%- if enable_thinking is not defined %}{%- set enable_thinking = false %}{%- endif %}": "off",
    "{%- if enable_thinking is defined and enable_thinking is true %}<think>{% endif %}": "off",
    "{%- set enable_thinking = enable_thinking | default(true) -%}": "on",
    // A bare test is read as before: llama-server always passes a value, so the author's default is unclear.
    "{%- if enable_thinking -%}<think>{%- endif -%}": "on",
  };
  for (const [source, expected] of Object.entries(forms)) assert.equal(templateReasoning(source).switch, expected, source);
  // Comments do not count, and nothing is read from a template that is not there.
  assert.deepEqual(templateReasoning("{# enable_thinking | default(false), reasoning_effort in ('low') #}plain"), { thinks: false });
  for (const missing of [undefined, null, "", "   ", 42]) assert.equal(templateReasoning(missing), undefined);
  assert.equal(templateReasoning(QWEN38_TEMPLATE), QWEN38, "a template read once is not parsed again");
});

test("Auto keeps a template's own default; On thinks; levels map to the efforts a template names, so none can fail", () => {
  // Laguna: Auto keeps thinking off (llama-server would switch it on), On thinks, recovery and closing stay off.
  assert.deepEqual(["auto", "on", "off", "high"].map(choice => wire(LAGUNA, choice)), ["template=off", "template=on", "template=off", "template=on+effort=high"]);
  assert.equal(wire(LAGUNA, "on", { floor: "low" }), "template=off");
  // Qwen3.8 (ThinkingCap): Auto and On unchanged; High is between medium and xhigh and takes the lower, Max is xhigh.
  assert.deepEqual(["auto", "on", "off", "low", "medium", "high", "max"].map(choice => wire(QWEN38, choice)),
    ["template=on", "template=on", "template=off", "template=on+effort=low", "template=on+effort=medium", "template=on+effort=medium", "template=on+effort=xhigh"]);
  assert.equal(resolveReasoning({ choice: "high", legacyEnable: true, family: "llama", model: "qwen3.8", template: QWEN38 }).note, "high -> medium on qwen3.8");
  assert.equal(wire(QWEN38, "max", { floor: "low" }), "template=off", "output recovery switches thinking off, as before");
  // gpt-oss cannot stop thinking: Off and the floors use its lowest effort; levels go out as before.
  assert.deepEqual(["auto", "off", "high", "max"].map(choice => wire(GPT_OSS, choice)), ["template=on", "template=off+effort=low", "template=on+effort=high", "template=on+effort=high"]);
  assert.equal(wire(GPT_OSS, "auto", { floor: "off" }), "template=off+effort=low");
  // Not "none" for Off: llama-server takes it for enable_thinking false and never passes it to the template.
  assert.equal(wire({ effort: { values: ["none", "minimal", "high"] }, thinks: true }, "off"), "template=off+effort=minimal");
  // Qwen3-Coder-Next and a server whose template is unknown: exactly what was sent before.
  for (const template of [CODER, undefined]) {
    assert.deepEqual(["auto", "on", "off", "low", "high", "max"].map(choice => wire(template, choice)),
      ["template=on", "template=on", "template=off", "template=on+effort=low", "template=on+effort=high", "template=on+effort=high"]);
  }
  // LLM_ENABLE_THINKING=false still means Off under Auto, and On still wins over it.
  assert.equal(wire(QWEN38, "auto", { legacyEnable: false }), "template=off");
  assert.equal(wire(LAGUNA, "on", { legacyEnable: false }), "template=on");
  // A template that names only "none" leaves levels at its default rather than switching thinking off.
  assert.equal(wire({ switch: "on", effort: { values: ["none"] }, thinks: true }, "high"), "template=on");
});
