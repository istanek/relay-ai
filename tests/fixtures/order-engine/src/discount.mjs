export function couponDiscount(subtotal, basisPoints) { return Math.round(subtotal * basisPoints / 10000); }
export function allocateDiscount(amount, weights) { return weights.map(() => Math.floor(amount / weights.length)); }
