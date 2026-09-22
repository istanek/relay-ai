import type { ToolDefinition } from "./tools";

/** Keep execution validation intact; avoid bounds llama.cpp expands into GBNF
 * repetitions that exceed its parser limit. This is a wire-format projection. */
export function llamaToolSchema(definitions: ToolDefinition[]): { tools: ToolDefinition[]; changed: boolean } {
  const tools = structuredClone(definitions);
  let changed = false;
  function project(schema: ToolDefinition["function"]["parameters"]) {
    if (schema.type === "string" && typeof schema.maxLength === "number" && schema.maxLength >= 2000) {
      schema.description = `${schema.description || ""} Maximum ${schema.maxLength} characters; validated before execution.`.trim();
      delete schema.maxLength;
      changed = true;
    }
    for (const child of Object.values(schema.properties || {})) project(child);
    if (schema.items) project(schema.items);
  }
  for (const tool of tools) project(tool.function.parameters);
  return { tools, changed };
}
