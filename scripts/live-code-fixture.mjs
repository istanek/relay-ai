// Shared immutable inputs and eight original assertions for real model smoke tests.
export const input = [{ sku: "red", quantity: 3, unitPriceCents: 199 }, { sku: "blue", quantity: 2, unitPriceCents: 350 }, { sku: "red", quantity: -1, unitPriceCents: 199 }];
export const checker = `import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {summarize} from './summarize.mjs';
const rows=JSON.parse(readFileSync('orders.json','utf8')), before=JSON.stringify(rows);
assert.deepEqual(summarize(rows), {items:[{sku:'blue',quantity:2,revenueCents:700},{sku:'red',quantity:2,revenueCents:398}],totalCents:1098});
assert.equal(JSON.stringify(rows),before);
assert.deepEqual(summarize([]),{items:[],totalCents:0});
assert.deepEqual(summarize([{sku:'a',quantity:1,unitPriceCents:10},{sku:'a',quantity:2,unitPriceCents:20}]),{items:[{sku:'a',quantity:3,revenueCents:50}],totalCents:50});
for(const row of [{sku:'',quantity:1,unitPriceCents:1},{sku:'a',quantity:0.5,unitPriceCents:1},{sku:'a',quantity:1,unitPriceCents:-1},{sku:'a',quantity:'1',unitPriceCents:1}]) assert.throws(()=>summarize([row]));
console.log(JSON.stringify({passed:true,checks:8}));
`;
export const prompt = "Implement summarize.mjs exporting pure summarize(rows). Read the supplied orders.json example and verify.mjs checks. Each row has nonempty string sku, integer quantity (negative returns allowed), nonnegative integer unitPriceCents. Reject malformed rows, including numeric strings, empty sku and fractional quantities. Aggregate quantities and quantity*unitPriceCents by sku, sort items by sku, return {items:[{sku,quantity,revenueCents}],totalCents}. Handle empty input and multiple prices for one sku; never mutate inputs. Use read_file/edit_file/write_file to implement. Do not modify orders.json or verify.mjs. Run node verify.mjs, repair failures and verify_task before claiming completion. No network or extra dependencies.";
