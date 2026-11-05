import { normalize, subtotal } from './cart.mjs';
import { delivery } from './shipping.mjs';
export function quote(input) {
  const lines = normalize(input.lines), grossCents = subtotal(lines), shippingCents = delivery(grossCents, input.zone || 'EU');
  return { lines, grossCents, discountCents: 0, taxCents: 0, shippingCents, totalCents: grossCents + shippingCents };
}
