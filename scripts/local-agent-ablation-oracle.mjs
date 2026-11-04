// Runs in its own process AFTER the model has finished. No model grades itself.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export function gradeModule(id, path) {
  const checks = [], check = (name, run) => { try { run(); checks.push({ name, passed: true }); }
    catch (error) { checks.push({ name, passed: false, error: String(error.message).slice(0, 500) }); } };
  let mod; try { mod = require(path); } catch (error) { return [{ name: 'module loads', passed: false, error: String(error.message).slice(0, 500) }]; }
  if (id === 'cart') {
    const f = mod.priceCart, exact = (lines, bps=0) => { const subtotal=lines.reduce((s,l)=>s+BigInt(l.priceCents)*BigInt(l.quantity),0n), discount=subtotal*BigInt(bps)/10000n;
      return { subtotalCents: Number(subtotal), discountCents: Number(discount), totalCents: Number(subtotal-discount) }; };
    for (const [name, lines, bps] of [['empty', [], 0], ['sum then round', [{priceCents:1,quantity:1},{priceCents:2,quantity:1}],5000],
      ['full discount', [{priceCents:231,quantity:3}],10000], ['zero price', [{priceCents:0,quantity:5}],100],
      ['large exact discount', [{priceCents:Number.MAX_SAFE_INTEGER,quantity:1}],9999],
      ['fractional rate', [{priceCents:997,quantity:7}],3333]]) check(name,()=>assert.deepEqual(f(lines,bps),exact(lines,bps)));
    for (const [i, lines] of [null, {}, 'x', [null], [{}], [{priceCents:-1,quantity:1}], [{priceCents:1.2,quantity:1}],
      [{priceCents:'2',quantity:1}], [{priceCents:2,quantity:0}], [{priceCents:2,quantity:1.5}],
      [{priceCents:NaN,quantity:1}], [{priceCents:2,quantity:Infinity}], [{priceCents:Number.MAX_SAFE_INTEGER+1,quantity:1}]].entries())
      check(`invalid lines ${i}`,()=>assert.throws(()=>f(lines),TypeError));
    for (const bps of [-1,10001,1.5,'100',NaN,Infinity,null]) check(`invalid discount ${String(bps)}`,()=>assert.throws(()=>f([],bps),TypeError));
    check('overflow product',()=>assert.throws(()=>f([{priceCents:Number.MAX_SAFE_INTEGER,quantity:2}]),RangeError));
    check('overflow sum',()=>assert.throws(()=>f([{priceCents:Number.MAX_SAFE_INTEGER,quantity:1},{priceCents:1,quantity:1}]),RangeError));
    check('frozen inputs',()=>{const lines=Object.freeze([Object.freeze({priceCents:123,quantity:2})]); assert.deepEqual(f(lines),exact(lines));});
  } else if (id === 'intervals') {
    const f=mod.mergeIntervals;
    for (const [name,input,expected] of [['empty',[],[]],['nested',[[1,10],[2,3],[4,8]],[[1,10]]],
      ['touching unsorted',[[4,6],[1,2],[2,4]],[[1,6]]], ['negative fractions',[[-1.5,0],[-2,-1.5],[2.25,3.5]],[[-2,0],[2.25,3.5]]],
      ['zero widths',[[2,2],[0,0],[1,1]],[[0,0],[1,1],[2,2]]], ['duplicate',[[1,2],[1,2]],[[1,2]]]])
      check(name,()=>assert.deepEqual(f(input),expected));
    for (const [i,input] of [null,{},'x',[null],[[1]],[[1,2,3]],[[2,1]],[['1',2]],[[NaN,2]],[[1,Infinity]],[[false,2]]].entries())
      check(`invalid input ${i}`,()=>assert.throws(()=>f(input),TypeError));
    check('frozen unsorted nested pairs',()=>assert.deepEqual(f(Object.freeze([Object.freeze([4,6]),Object.freeze([1,3]),Object.freeze([2,5])])),[[1,6]]));
    check('no alias',()=>{ const input=[[1,2],[4,5]], result=f(input); assert.notEqual(result,input); assert.notEqual(result[0],input[0]); assert.notEqual(result[1],input[1]); result[0][0]=0; assert.equal(input[0][0],1); });
    check('input unchanged after nested merge',()=>{const input=[[3,7],[1,9],[2,4]], before=structuredClone(input); f(input); assert.deepEqual(input,before);});
  } else throw new Error('Unknown oracle');
  return checks;
}
if (process.argv[2] && process.argv[3]) console.log(JSON.stringify(gradeModule(process.argv[2], process.argv[3])));
