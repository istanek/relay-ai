// Independent post-run audit of the coding benchmark, derived from SPEC.md.
// Run outside the agent workspace; does not alter or replace its original tests.
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function auditOrderEngine(workspace) {
  const root = resolve(workspace), results = [];
  const check = (name, fn) => {
    try { fn(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: error.message }); }
  };
  const load = name => import(pathToFileURL(join(root, 'src', `${name}.mjs`)).href);
  const [money, cart, discounts, tax, shipping, inventory, quotes, orders, reports, output] =
    await Promise.all(['money', 'cart', 'discount', 'tax', 'shipping', 'inventory', 'quote', 'orders', 'reports', 'csv'].map(load));
  const freeze = value => {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
  };
  const MAX = Number.MAX_SAFE_INTEGER, unsafe = MAX + 1;
  const line = (sku, qty, unitCents) => ({ sku, qty, unitCents });
  const invalidSafe = [-1, 0.5, NaN, Infinity, unsafe, '1', null];
  check('money: reject trailing newline and Unicode digits', () => {
    for (const value of ['1\n', '1\r\n', '１', '١', '0x10', '1_000']) assert.throws(() => money.parsePrice(value), JSON.stringify(value));
  });
  check('money: round-trip boundary cents exactly', () => {
    for (const cents of [0, 1, 9, 10, 99, 100, 101, MAX - 1, MAX]) assert.equal(money.parsePrice(money.formatCents(cents)), cents);
  });
  check('cart: strips extra fields and returns fresh lines', () => {
    const input = freeze([{ ...line('a', 1, 0), extra: 'ignore' }]);
    assert.deepEqual(cart.normalize(input), [line('a', 1, 0)]);
    assert.notEqual(cart.normalize(input)[0], input[0]);
  });
  check('cart: unsafe quantities and prices rejected', () => {
    assert.throws(() => cart.normalize([line('a', unsafe, 0)]));
    assert.throws(() => cart.normalize([line('a', 1, unsafe)]));
  });
  check('cart: duplicate zero-price quantity overflow rejected', () => {
    assert.throws(() => cart.normalize([line('a', MAX, 0), line('a', 1, 0)]));
  });
  check('cart: sum of individually safe lines cannot overflow', () => {
    assert.throws(() => cart.subtotal([line('a', 1, MAX), line('b', 1, 1)]));
  });
  check('cart: prototype-shaped SKUs are literal and ordered', () => {
    assert.deepEqual(cart.normalize(freeze([line('__proto__', 1, 2), line('constructor', 2, 3), line('__proto__', 3, 2)])),
      [line('__proto__', 4, 2), line('constructor', 2, 3)]);
  });
  check('discount and tax: invalid cents rejected', () => {
    for (const value of invalidSafe) {
      assert.throws(() => discounts.couponDiscount(value, 0), String(value));
      assert.throws(() => tax.taxFor(value, 0), String(value));
    }
  });
  check('discount and tax: non-integer or out-of-range rates rejected', () => {
    for (const rate of [-1, 10001, 0.5, NaN, Infinity, '1', null]) {
      assert.throws(() => discounts.couponDiscount(0, rate), String(rate));
      assert.throws(() => tax.taxFor(0, rate), String(rate));
    }
  });
  check('discount and tax: exact arithmetic at safe-integer boundary', () => {
    for (const cents of [0, 1, 5, 9999, MAX - 1, MAX]) for (const rate of [0, 1, 4999, 5000, 9999, 10000]) {
      const product = BigInt(cents) * BigInt(rate);
      assert.equal(discounts.couponDiscount(cents, rate), Number(product / 10000n));
      assert.equal(tax.taxFor(cents, rate), Number((product + 5000n) / 10000n));
    }
  });
  check('allocation: invalid amount or weight rejected', () => {
    for (const value of invalidSafe) {
      assert.throws(() => discounts.allocateDiscount(value, [MAX]), String(value));
      assert.throws(() => discounts.allocateDiscount(0, [value]), String(value));
    }
  });
  check('allocation: zero weights, full allocation and stable ties', () => {
    assert.deepEqual(discounts.allocateDiscount(2, freeze([0, 1, 1, 1])), [0, 1, 1, 0]);
    assert.deepEqual(discounts.allocateDiscount(6, [0, 1, 2, 3]), [0, 1, 2, 3]);
    assert.deepEqual(discounts.allocateDiscount(0, [0, 0, 0]), [0, 0, 0]);
    assert.throws(() => discounts.allocateDiscount(1, [0, 0]));
  });
  check('allocation: sum, bounds, floor shares and largest remainders', () => {
    // Deterministic varying inputs; properties do not call a copy of the implementation.
    for (let seed = 1; seed <= 31; seed++) {
      const weights = [seed % 5, seed * 17, seed % 7 + 1, seed * 13];
      const sum = weights.reduce((a, b) => a + b, 0), amount = seed * 11 % (sum + 1);
      const actual = discounts.allocateDiscount(amount, freeze(weights));
      assert.equal(actual.length, weights.length);
      assert.equal(actual.reduce((a, b) => a + b, 0), amount);
      const floors = weights.map(w => Number(BigInt(amount) * BigInt(w) / BigInt(sum)));
      const remainders = weights.map(w => BigInt(amount) * BigInt(w) % BigInt(sum));
      actual.forEach((n, i) => {
        assert.ok(Number.isSafeInteger(n) && n >= 0 && n <= weights[i]);
        assert.ok(n === floors[i] || n === floors[i] + 1);
        if (n === floors[i] + 1) actual.forEach((m, j) => {
          if (m === floors[j]) assert.ok(remainders[i] > remainders[j] || (remainders[i] === remainders[j] && i < j));
        });
      });
    }
  });
  check('delivery: every zone, free threshold and express surcharge', () => {
    for (const [zone, base] of [['EU', 500], ['US', 900], ['OTHER', 1500]]) {
      assert.equal(shipping.delivery(9999, zone, true), base + 700);
      assert.equal(shipping.delivery(10000, zone), 0);
      assert.equal(shipping.delivery(MAX, zone, true), 700);
    }
  });
  check('delivery: unsafe cents and wrong option types rejected', () => {
    for (const value of invalidSafe) assert.throws(() => shipping.delivery(value, 'EU'), String(value));
    for (const zone of ['eu', '', null, 'toString']) assert.throws(() => shipping.delivery(0, zone));
    for (const express of [0, 1, null, 'false']) assert.throws(() => shipping.delivery(0, 'EU', express));
  });
  check('inventory: validates unused stock entries as well', () => {
    for (const count of invalidSafe) for (const operation of [inventory.reserve, inventory.release]) {
      assert.throws(() => operation({ unused: count }, []), String(count));
    }
  });
  check('inventory: duplicate and unsafe quantity rejected without mutation', () => {
    const stock = freeze({ a: MAX });
    for (const operation of [inventory.reserve, inventory.release]) {
      assert.throws(() => operation(stock, [{ sku: 'a', qty: unsafe }]));
      assert.throws(() => operation(stock, [{ sku: 'a', qty: MAX }, { sku: 'a', qty: 1 }]));
    }
  });
  check('inventory: inherited names never count as available stock', () => {
    assert.throws(() => inventory.reserve({}, [{ sku: 'constructor', qty: 1 }]));
    const result = inventory.release(freeze({}), [{ sku: 'constructor', qty: 2 }, { sku: '__proto__', qty: 3 }]);
    assert.equal(result.constructor, 2);
    assert.equal(result.__proto__, 3);
    assert.equal(Object.hasOwn(result, '__proto__'), true);
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
  });
  check('quote: empty cart still validates each option', () => {
    for (const options of [{ couponBps: -1 }, { couponBps: NaN }, { taxBps: 10001 }, { zone: 'eu' }, { express: 'yes' }]) {
      assert.throws(() => quotes.quote({ lines: [], ...options }), JSON.stringify(options));
    }
  });
  check('quote: default EU and discounted free-shipping threshold', () => {
    const q = quotes.quote({ lines: [line('x', 1, 10000)], couponBps: 1 });
    assert.equal(q.shippingCents, 500);
    assert.equal(q.totalCents, 10499);
  });
  check('quote: tax rounds per line, not on combined net', () => {
    const q = quotes.quote(freeze({ lines: [line('a', 1, 5), line('b', 1, 5)], taxBps: 1000 }));
    assert.equal(q.taxCents, 2);
    assert.deepEqual(q.lines.map(l => l.taxCents), [1, 1]);
    assert.equal(q.totalCents, 512);
  });
  check('quote: totals cannot overflow from tax or express shipping', () => {
    assert.throws(() => quotes.quote({ lines: [line('x', 1, MAX)], express: true }));
    assert.throws(() => quotes.quote({ lines: [line('x', 1, MAX)], taxBps: 1 }));
  });
  check('quote: 100% discount still preserves stable line accounting', () => {
    const q = quotes.quote(freeze({ lines: [line('a', 1, 1), line('b', 2, 2)], couponBps: 10000, taxBps: 2100 }));
    assert.equal(q.discountCents, 5);
    assert.deepEqual(q.lines.map(l => [l.netCents, l.taxCents]), [[0, 0], [0, 0]]);
    assert.equal(q.totalCents, 500);
  });
  const quoted = freeze({ lines: [{ ...line('x', 2, 10), grossCents: 20, discountCents: 0, netCents: 20, taxCents: 0 }],
    grossCents: 20, discountCents: 0, taxCents: 0, shippingCents: 500, totalCents: 520 });
  check('lifecycle: zero creation timestamp is valid', () => {
    assert.equal(orders.createOrder('zero', quoted, 0).createdAt, 0);
  });
  check('lifecycle: complete transition matrix', () => {
    const allowed = new Set(['draft>paid', 'draft>cancelled', 'paid>shipped', 'paid>cancelled', 'shipped>delivered']);
    for (const from of ['draft', 'paid', 'shipped', 'delivered', 'cancelled']) {
      for (const to of ['draft', 'paid', 'shipped', 'delivered', 'cancelled']) {
        const input = freeze({ ...structuredClone(quoted), id: 'x', createdAt: 0, status: from, refundedCents: 0 });
        if (allowed.has(`${from}>${to}`)) {
          const next = orders.transition(input, to);
          assert.equal(next.status, to);
          assert.notEqual(next.lines[0], input.lines[0]);
        } else assert.throws(() => orders.transition(input, to), `${from}>${to}`);
      }
    }
  });
  check('refund: paid, shipped and delivered all permit exact remaining amount', () => {
    for (const status of ['paid', 'shipped', 'delivered']) {
      const input = freeze({ ...structuredClone(quoted), status, refundedCents: 20 });
      const out = orders.refund(input, 500);
      assert.equal(out.refundedCents, 520);
      assert.notEqual(out.lines[0], input.lines[0]);
      assert.throws(() => orders.refund(out, 1));
    }
  });
  check('refund: zero, unsafe and fractional values rejected', () => {
    for (const value of [0, ...invalidSafe]) assert.throws(() => orders.refund({ ...quoted, status: 'paid', refundedCents: 0 }, value));
  });
  check('report: refunds reduce revenue but not quantities', () => {
    const result = reports.summarize(freeze([{ ...quoted, status: 'delivered', refundedCents: 520 }, { ...quoted, status: 'draft', refundedCents: 0 }]));
    assert.deepEqual(result, { count: 1, revenueCents: 0, unitsBySku: { x: 2 } });
  });
  const pages = freeze([{ id: 'z', createdAt: 2 }, { id: 'b', createdAt: 1 }, { id: 'a', createdAt: 1 }, { id: 'c', createdAt: 3 }]);
  check('pagination: zero offset and offset distinct from page number', () => {
    assert.deepEqual(reports.paginate(pages, 0, 2).map(r => r.id), ['a', 'b']);
    assert.deepEqual(reports.paginate(pages, 2, 1).map(r => r.id), ['z']);
    assert.deepEqual(reports.paginate(pages, MAX, 1), []);
  });
  check('pagination: rejects every invalid safe-integer offset', () => {
    for (const offset of invalidSafe) assert.throws(() => reports.paginate(pages, offset, 1), String(offset));
  });
  check('pagination: rejects every invalid safe-integer limit', () => {
    for (const limit of [0, ...invalidSafe]) assert.throws(() => reports.paginate(pages, 0, limit), String(limit));
  });
  check('CSV: quotes adjacent quotes and preserves empty fields and CRLF', () => {
    assert.equal(output.csv(freeze([['', '""', 'a\r\nb', ''], ['=1+1', 'tab\tvalue']])), ',"""""","a\r\nb",\r\n=1+1,tab\tvalue\r\n');
    assert.equal(output.csv([[]]), '\r\n');
  });
  const passed = results.filter(r => r.passed).length;
  return { workspace: root, passed, failed: results.length - passed, total: results.length, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.ok(process.argv[2], 'Usage: node tests/order-engine-spec-audit.mjs <completed workspace>');
  const result = await auditOrderEngine(process.argv[2]);
  console.log(JSON.stringify(result, null, 2));
  if (result.failed) process.exitCode = 1;
}
