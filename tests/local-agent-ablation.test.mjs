import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempWorkspace } from './helpers.mjs';
import { ablationCases } from '../scripts/local-agent-ablation-cases.mjs';
import { gradeModule } from '../scripts/local-agent-ablation-oracle.mjs';

test('held-out coding checks reject both original buggy modules', () => {
  const workspace=tempWorkspace();
  try { for(const scenario of ablationCases) {
    const path=join(workspace.path,scenario.target);writeFileSync(path,scenario.initial[scenario.target]);
    const checks=gradeModule(scenario.id,path);
    assert.ok(checks.length>=20);assert.ok(checks.some(c=>!c.passed));assert.ok(checks.some(c=>c.passed));
  } } finally { workspace.cleanup(); }
});

test('the independent oracle accepts exact integer cents and immutable validated intervals', () => {
  const workspace=tempWorkspace();
  try {
    const cart=join(workspace.path,'reference-cart.cjs');writeFileSync(cart,`exports.priceCart=(lines,bps=0)=>{
      if(!Array.isArray(lines)||!Number.isInteger(bps)||bps<0||bps>10000)throw new TypeError();let total=0n;
      for(const line of lines){if(!line||!Number.isSafeInteger(line.priceCents)||line.priceCents<0||!Number.isSafeInteger(line.quantity)||line.quantity<=0)throw new TypeError();
        total+=BigInt(line.priceCents)*BigInt(line.quantity);if(total>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError();}
      const discount=total*BigInt(bps)/10000n;return {subtotalCents:Number(total),discountCents:Number(discount),totalCents:Number(total-discount)};};`);
    const intervals=join(workspace.path,'reference-intervals.cjs');writeFileSync(intervals,`exports.mergeIntervals=input=>{
      if(!Array.isArray(input))throw new TypeError();for(const pair of input)if(!Array.isArray(pair)||pair.length!==2||!pair.every(Number.isFinite)||pair[0]>pair[1])throw new TypeError();
      const out=[];for(const pair of input.map(p=>[...p]).sort((a,b)=>a[0]-b[0])){const last=out.at(-1);if(last&&pair[0]<=last[1])last[1]=Math.max(last[1],pair[1]);else out.push(pair);}return out;};`);
    for(const [id,path]of [['cart',cart],['intervals',intervals]]) { const checks=gradeModule(id,path);assert.ok(checks.every(c=>c.passed),JSON.stringify(checks.filter(c=>!c.passed))); }
  } finally {workspace.cleanup();}
});
