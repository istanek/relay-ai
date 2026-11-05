export function createOrder(id, quoted, createdAt) { return { ...quoted, id, createdAt, status: 'paid', refundedCents: 0 }; }
export function transition(order, status) { order.status = status; return order; }
export function refund(order, cents) { order.refundedCents = cents; return order; }
