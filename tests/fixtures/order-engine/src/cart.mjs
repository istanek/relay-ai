export function normalize(lines) { return lines; }
export function subtotal(lines) { return lines.reduce((sum, row) => sum + row.unitCents, 0); }
