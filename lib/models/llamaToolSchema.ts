import type { Schema, ToolDefinition } from "../tools/toolTypes";

/**
 * llama.cpp compiles the tool schema into a GBNF grammar and turns every length,
 * range and item bound into counted repetitions. Enough of them, or one large
 * one, and the server answers 400 "Failed to initialize samplers: failed to
 * parse grammar" before generating a token; seen with Qwen3.6, Qwen3.8 and
 * Qwen3-Coder-Next builds, and the exact per-build limit is not documented.
 * The bounds stay in force at execution time in tools.ts. On the wire they
 * travel in the descriptions, which the model still reads. Structure, required
 * keys and enums are kept: those are cheap for the grammar and useful to the model.
 */
export function llamaToolSchema(definitions: ToolDefinition[]): { tools: ToolDefinition[]; changed: boolean } {
  const tools = structuredClone(definitions);
  let changed = false;
  const note = (schema: Schema, text: string) => { schema.description = `${schema.description || ""} ${text}`.trim(); };
  function project(schema: Schema) {
    if (schema.type === "string" && (schema.maxLength !== undefined || schema.minLength !== undefined)) {
      if (schema.maxLength !== undefined) note(schema, `Max ${schema.maxLength} chars.`);
      // A one-character minimum is the ordinary non-empty string; only larger minimums need a word.
      if (schema.minLength !== undefined && schema.minLength > 1) note(schema, `Min ${schema.minLength} chars.`);
      delete schema.maxLength; delete schema.minLength; changed = true;
    }
    if (schema.type === "integer" && (schema.minimum !== undefined || schema.maximum !== undefined)) {
      note(schema, `Integer${schema.minimum !== undefined ? ` from ${schema.minimum}` : ""}${schema.maximum !== undefined ? ` to ${schema.maximum}` : ""}.`);
      delete schema.minimum; delete schema.maximum; changed = true;
    }
    if (schema.type === "array" && schema.maxItems !== undefined) {
      note(schema, `Max ${schema.maxItems} items.`);
      delete schema.maxItems; changed = true;
    }
    for (const child of Object.values(schema.properties || {})) project(child);
    if (schema.items) project(schema.items);
  }
  for (const tool of tools) project(tool.function.parameters);
  return { tools, changed };
}
