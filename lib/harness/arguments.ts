import type { Schema } from "../tools/toolTypes";

/** Unconditional constraints from a discovered service. Its schema is external data. Do not execute
 * patterns, follow references, coerce arguments or assume all objects are closed like Relay's own tools. */
export type DiscoveredInput = { required?: readonly string[]; properties?: Readonly<Record<string, unknown>> };

export function discoveredInputProblem(input: Record<string, unknown>, schema: DiscoveredInput): string | undefined {
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(input, key)) return "Missing required tool input.";
  }
  for (const [key, value] of Object.entries(input)) {
    const field = schema.properties?.[key];
    if (!field || typeof field !== "object" || !("enum" in field) || !Array.isArray(field.enum)) continue;
    if (field.enum.every(item => item === null || typeof item !== "object") && !field.enum.includes(value)) {
      return "Unsupported tool input.";
    }
  }
}

/**
 * Checking a tool call's arguments against its schema, for every tool (lib/tools/tools.ts executeTool) and for a schema
 * that holds the same fields a second time (a browser call's steps, lib/integrations/browserTool.ts). Every rejection names the
 * bound and what arrived, so the model corrects it in one round.
 */

export function validate(value: unknown, schema: Schema, at: string): void {
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${at} must be an object.`);
    const object = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in object)) throw new Error(`${at}.${key} is required.`);
    for (const [key, item] of Object.entries(object)) {
      const child = schema.properties?.[key];
      if (!child) throw new Error(`${at}.${key} is unknown. Allowed: ${Object.keys(schema.properties ?? {}).join(", ")}.`);
      validate(item, child, `${at}.${key}`);
    }
  } else if (schema.type === "array") {
    if (Array.isArray(value) && schema.minItems !== undefined && value.length < schema.minItems) {
      throw new Error(`${at} requires at least ${schema.minItems} items.`);
    }
    if (!Array.isArray(value) || value.length > (schema.maxItems ?? Infinity)) throw new Error(`${at} must be an array with at most ${schema.maxItems} items; received ${Array.isArray(value) ? `${value.length} items` : received(value)}.`);
    for (const item of value) validate(item, schema.items!, `${at}[]`);
  } else if (schema.type === "string") {
    const min = schema.minLength ?? 0;
    const bounds = [min > 0 ? `at least ${min} character${min === 1 ? "" : "s"}` : "", schema.maxLength !== undefined ? `at most ${schema.maxLength} characters` : ""].filter(Boolean).join(" and ");
    if (typeof value !== "string" || value.length < min || value.length > (schema.maxLength ?? Infinity)) throw new Error(`${at} must be a string${bounds ? ` of the allowed length (${bounds})` : ""}; received ${typeof value === "string" ? `${value.length} characters` : received(value)}.`);
    if (schema.enum && !schema.enum.includes(value)) throw new Error(`${at} must be one of ${schema.enum.join(", ")}; received ${JSON.stringify(value).slice(0, 60)}.`);
  } else if (schema.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) throw new Error(`${at} must be an integer from ${schema.minimum} to ${schema.maximum}; received ${typeof value === "number" ? value : received(value)}.`);
  } else if (schema.type === "boolean") {
    if (typeof value !== "boolean") throw new Error(`${at} must be true or false; received ${received(value)}.`);
  }
}
const received = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "a list" : `a ${typeof value}`;

/**
 * A list or object that arrived as its JSON text ("[{...}]") is the list: local models encode a nested argument twice,
 * and refusing it cost a whole round to learn nothing (32 s in a live run, 2026-11-11). Only where the schema wants a
 * list or object and the text parses to one; anything else reaches validate as it came.
 */
export function structured(value: unknown, schema: Schema): unknown {
  if (schema.type !== "array" && schema.type !== "object") return value;
  if (typeof value === "string" && /^\s*[[{]/.test(value)) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (schema.type === "array" ? Array.isArray(parsed) : Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed)) value = parsed;
    } catch { /* Not JSON: validate says what was expected. */ }
  }
  if (Array.isArray(value)) return schema.type === "array" && schema.items ? value.map(item => structured(item, schema.items!)) : value;
  if (!value || typeof value !== "object" || schema.type !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, schema.properties?.[key] ? structured(item, schema.properties[key]) : item]));
}
