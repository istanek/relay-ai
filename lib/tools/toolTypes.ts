/** Wire-format tool schema. The catalog in tools.ts owns the definitions;
 * provider adapters only transport them and llamaToolSchema.ts projects them,
 * so neither needs to import the catalog itself. */
export type Schema = { type: string; description?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: string[]; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; maxItems?: number };
export type ToolDefinition = { type: "function"; function: { name: string; description: string; parameters: Schema } };
