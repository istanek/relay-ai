export function delivery(subtotal, zone, express = false) { return subtotal > 10000 ? 0 : (zone === 'EU' ? 500 : 900) + (express ? 700 : 0); }
