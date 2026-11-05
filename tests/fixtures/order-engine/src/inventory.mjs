export function reserve(stock, lines) { for (const line of lines) stock[line.sku] -= line.qty; return stock; }
export function release(stock, lines) { for (const line of lines) stock[line.sku] += line.qty; return stock; }
