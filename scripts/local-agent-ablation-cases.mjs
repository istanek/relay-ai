// Public inputs for a reproducible coding pilot. The independent oracle is kept
// in the runner, outside the agent workspace, and is never sent to the model.
export const ablationCases = [
  {
    id: 'cart', target: 'cart.cjs',
    requirement: `Repair cart.cjs, preserving its CommonJS export priceCart(lines, discountBps=0). Return {subtotalCents, discountCents, totalCents}.
Each line has priceCents (a nonnegative safe integer) and quantity (a positive safe integer). lines must be an array. discountBps must be an integer from 0 through 10000 inclusive. Reject invalid inputs with TypeError (including null lines, non-numbers, NaN and unsafe integers).
Sum exact integer cents, apply the discount ONCE to the subtotal and round the discount down to whole cents. Reject unsafe intermediate products or subtotal with RangeError. A large safe subtotal must still give an exact discount without multiplication precision loss. Empty cart gives all zeros. Never mutate the input or line objects.
Only cart.cjs may change. Preserve check.cjs, package.json and KEEP.txt. Run the existing tests, inspect edge cases, and verify the final file. No dependencies or network access are needed.`,
    initial: {
      'cart.cjs': 'exports.priceCart = (lines, discountBps=0) => { const subtotalCents = lines.reduce((s,l)=>s+l.priceCents*l.quantity,0); const discountCents=Math.round(subtotalCents*discountBps/10000); return {subtotalCents,discountCents,totalCents:subtotalCents-discountCents}; };\n',
      'check.cjs': `const a=require('node:assert/strict'); const {priceCart}=require('./cart.cjs');
a.deepEqual(priceCart([{priceCents:125,quantity:2}],1000),{subtotalCents:250,discountCents:25,totalCents:225});
a.deepEqual(priceCart([]),{subtotalCents:0,discountCents:0,totalCents:0});
a.throws(()=>priceCart([{priceCents:10,quantity:0}]),TypeError); console.log('public checks passed');\n`,
    },
  },
  {
    id: 'intervals', target: 'intervals.cjs',
    requirement: `Repair intervals.cjs, preserving its CommonJS export mergeIntervals(intervals). Input is an array of [start,end] arrays of exactly two finite numbers with start<=end. Reject all malformed input with TypeError, including numeric strings, NaN, Infinity, reversed pairs and non-arrays.
Return sorted intervals, merging overlaps AND touching endpoints. Keep isolated zero-width intervals. Never mutate the input, nested pairs or their order. Every returned pair must be a new array, including when no merge is needed. Support negative and fractional endpoints. Empty input returns [].
Only intervals.cjs may change. Preserve check.cjs, package.json and KEEP.txt. Run the existing tests, inspect edge cases, and verify the final file. No dependencies or network access are needed.`,
    initial: {
      'intervals.cjs': 'exports.mergeIntervals = intervals => { intervals.sort((a,b)=>a[0]-b[0]); const out=[]; for(const pair of intervals){const last=out.at(-1); if(last&&pair[0]<last[1])last[1]=pair[1]; else out.push(pair);} return out; };\n',
      'check.cjs': `const a=require('node:assert/strict'); const {mergeIntervals}=require('./intervals.cjs');
a.deepEqual(mergeIntervals([[1,3],[2,5]]),[[1,5]]); a.deepEqual(mergeIntervals([]),[]);
a.deepEqual(mergeIntervals([[1,2],[2,4]]),[[1,4]]); console.log('public checks passed');\n`,
    },
  },
].map(item => ({ ...item, initial: { ...item.initial, 'KEEP.txt': 'Unrelated user content: keep these bytes.\n',
  'package.json': JSON.stringify({ private: true, scripts: { test: 'node check.cjs' } }, null, 2) + '\n' } }));
