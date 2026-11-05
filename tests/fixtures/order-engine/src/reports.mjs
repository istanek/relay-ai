export function summarize(orders) { return { count: orders.length, revenueCents: orders.reduce((a, b) => a + b.totalCents, 0), unitsBySku: {} }; }
export function paginate(orders, offset, limit) { return orders.sort((a, b) => a.createdAt - b.createdAt).slice(offset, limit); }
