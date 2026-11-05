# Offline order engine repair

Repair the existing modules in src/. This is an offline project: use Node built-ins, no downloads or dependencies. Preserve this specification, package.json and tests/ exactly. Fix production code, never weaken the supplied acceptance tests. Public functions below must work for arbitrary valid inputs, not just fixture examples. Functions must not mutate any input object or array.

## Money: src/money.mjs

parsePrice(text): strict nonnegative decimal string with one or two optional decimal digits, no exponent, sign, whitespace or thousands separator. Return safe integer cents; invalid/overflow throws. Leading zeroes are allowed. formatCents(cents): nonnegative safe integer to decimal string with exactly two digits; invalid throws.

## Cart: src/cart.mjs

normalize(lines): array of {sku,qty,unitCents}; sku nonempty string, qty positive safe integer, unitCents nonnegative safe integer. Merge repeated SKU with identical prices preserving first occurrence order. Conflicting prices, unsafe totals or invalid lines throw. Return fresh objects containing only these three fields. subtotal(lines) normalizes then sums qty*unitCents safely. Empty array valid.

## Discounts: src/discount.mjs

couponDiscount(subtotal,basisPoints): nonnegative safe integer subtotal and integer basisPoints 0..10000; return floor(subtotal*basisPoints/10000) with exact integer arithmetic. allocateDiscount(amount,weights): nonnegative safe integers, amount <= sum(weights); return proportional integer allocation by floor shares, then largest fractional remainder, ties original index. Sum must equal amount. Empty/zero weights allow amount=0 only. Never allocate above a weight. Use exact arithmetic where multiplication could overflow Number precision.

## Tax and delivery: src/tax.mjs, src/shipping.mjs

taxFor(netCents,basisPoints): nonnegative safe integer net and integer rate 0..10000, round half up on net*rate/10000 using exact arithmetic. delivery(subtotal,zone,express=false): nonnegative safe integer subtotal; zone exactly EU/US/OTHER; express boolean. Standard base EU=500, US=900, OTHER=1500 cents, free when subtotal >=10000. Express always adds 700, including on free standard shipping. Invalid arguments throw.

## Inventory: src/inventory.mjs

reserve(stock,lines) and release(stock,lines): stock is an object mapping SKU to nonnegative safe integer quantity; lines array {sku,qty}, positive safe integer qty. Combine duplicate lines. reserve throws on unknown SKU or insufficient combined stock; no partial mutation. release allows new SKUs starting at zero. Invalid inputs/overflow throw. Return a fresh stock object. Treat SKU '__proto__' as a literal own key, never change the object prototype.

## Quote: src/quote.mjs

quote({lines,couponBps=0,taxBps=0,zone='EU',express=false}): use all the above rules. For each normalized line return {sku,qty,unitCents,grossCents,discountCents,netCents,taxCents}. Allocate total discount proportionally across gross line values. Tax each discounted line separately. Shipping threshold uses discounted subtotal. Return {lines,grossCents,discountCents,taxCents,shippingCents,totalCents}; total = gross-discount+tax+shipping. Reject unsafe totals. Empty cart shipping=0, all totals zero; still validate option values.

## Order lifecycle: src/orders.mjs

createOrder(id,quoted,createdAt): nonempty string id and integer nonnegative createdAt; deep-copy quote fields, add id, createdAt, status:'draft', refundedCents:0. transition(order,status): only draft->paid/cancelled, paid->shipped/cancelled, shipped->delivered. Delivered/cancelled terminal; same-state and all other transitions throw. refund(order,cents): only paid/shipped/delivered, positive safe integer cents; accumulated refund cannot exceed order.totalCents. Every returned order must be deeply independent of the original nested lines.

## Reporting: src/reports.mjs

summarize(orders): count and revenueCents for paid/shipped/delivered orders only. Revenue is sum(totalCents-refundedCents). Return {count,revenueCents,unitsBySku}; sum line quantities per SKU across included orders (refunds do not reduce quantity). '__proto__' is an own data key when encountered, no prototype mutation. Empty list returns zero totals and empty object. paginate(orders,offset,limit): validate offset nonnegative safe integer, limit positive safe integer; return slice after ascending createdAt then lexicographic id sorting, leaving input untouched.

## CSV: src/csv.mjs

csv(rows): array of string arrays. RFC-style escape fields containing comma, quote, CR or LF by double quotes and double interior quotes. Join columns with comma and rows with CRLF, including one trailing CRLF for nonempty input. Empty rows -> empty string. No mutation. This is textual export, not formula execution.

## CLI: src/cli.mjs

node src/cli.mjs <input.json>: read quote input as UTF-8 JSON, print one JSON quote to stdout. Invalid JSON/input or missing filename: nonzero exit, meaningful stderr, no stdout output or files. No server or package installation required.

## Working approach

Run npm test or node tests/acceptance.mjs for baseline and after repairs. Fix failures through the real execution tools. Save work incrementally; keep a concise progress.md so a long task can pick up after compaction. Delete only your own temporary helper files. Deliver source and progress.md plus the final actual test result. Checks are read-only and must stay byte-for-byte unchanged.
