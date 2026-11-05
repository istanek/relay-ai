export function parsePrice(text) { return Math.round(parseFloat(text) * 100); }
export function formatCents(cents) { return String(cents / 100); }
