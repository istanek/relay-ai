/**
 * Structural equality for JSON-shaped data (plain objects, arrays, primitives).
 *
 * Polls parse a fresh copy of the same data every few seconds. Setting that copy
 * as React state re-renders everything that reads it, even when nothing changed,
 * so the pollers keep the previous value when this says the two are equal.
 * A missing key and a key holding undefined count as equal, because JSON drops
 * undefined while objects built in the app often carry it.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) if (!deepEqual(a[index], b[index])) return false;
    return true;
  }
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) if (!deepEqual(left[key], right[key])) return false;
  for (const key of Object.keys(right)) if (!(key in left) && right[key] !== undefined) return false;
  return true;
}

/** The previous value when the next one is structurally the same, so React sees no change. */
export const keepIfEqual = <T,>(previous: T, next: T): T => deepEqual(previous, next) ? previous : next;
