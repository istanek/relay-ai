/** Wire-format tool schema. The catalog in tools.ts owns the definitions;
 * provider adapters only transport them and llamaToolSchema.ts projects them,
 * so neither needs to import the catalog itself. */
export type Schema = { type: string; description?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: string[]; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; minItems?: number; maxItems?: number };
export type ToolDefinition = { type: "function"; function: { name: string; description: string; parameters: Schema } };

/** Shorthands the catalog writes its parameters with. A string takes at least one character unless `optionalEmpty`. */
export const str = (description: string, optionalEmpty = false): Schema => ({ type: "string", description, minLength: optionalEmpty ? 0 : 1 });
export const integer = (description: string, minimum: number, maximum: number): Schema => ({ type: "integer", description, minimum, maximum });
