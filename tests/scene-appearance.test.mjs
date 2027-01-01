import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { compareAppearance } from "../lib/review/sceneAppearance.ts";

const whole = [{ id:"surface", box:[0,0,1,1] }];

function frame(pixel, width=192, height=132) {
  const data = Buffer.alloc(width*height*3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x,y), (y*width+x)*3);
  }
  return sharp(data, { raw:{width,height,channels:3} }).png().toBuffer();
}
const plaid = (x,y) => ((x>>3)+(y>>3))%2 ? [142,107,81] : [69,48,29];
const trim = offset => (x,y) => Math.abs(x-offset) < 3 && y >= 10 && y < 120 ? [69,54,38] : [200,193,172];

test("identifies local material simplification, without penalizing an improved crop", async () => {
  const ref = await frame(plaid);
  const old = await frame((x,y) => x < 96 ? plaid(x+1,y) : [102,80,54]);
  const now = await frame((x,y) => x < 96 ? [102,80,54] : plaid(x,y));
  const result = await compareAppearance(ref, now, old, [
    { id:"lost", box:[0,0,.49,1] }, { id:"fixed", box:[.51,0,1,1] },
  ]);
  assert.deepEqual(result.map(r => r.id), ["lost"]);
  assert.match(result[0].reason,/edges/);
});

test("distinguishes displaced or absent trim from small framing jitter", async () => {
  const ref = await frame(trim(89)), old = await frame(trim(88)), empty = await frame(trim(-30));
  assert.deepEqual(await compareAppearance(ref,await frame(trim(92)),old,whole), []);
  for (const now of [empty, await frame(trim(123))]) {
    const issues = await compareAppearance(ref,now,old,whole);
    assert.deepEqual(issues.map(r => r.id), ["surface"]);
  }
  assert.deepEqual(await compareAppearance(ref,empty,empty,whole), []);
});

test("detects substantial hue swap with uneven lighting and a minority of neutral pixels", async () => {
  const color = rgb => frame((x,y) => y < 24 ? [196,199,196] : rgb.map(c => Math.round(c*(.6+x/400))));
  const ref = await color([168,91,47]), prev = await color([163,98,57]), blue = await color([42,85,162]);
  const result = await compareAppearance(ref,blue,prev,whole);
  assert.equal(result.length, 1);
  assert.match(result[0].reason,/color/);
  assert.deepEqual(await compareAppearance(ref,blue,blue,whole), []);
  assert.deepEqual(await compareAppearance(ref,await color([223,225,230]),prev,whole), []);
});

test("tolerates brighter exposure, noisy resampling and JPEG compression", async () => {
  const ref = await frame(plaid);
  const bright = await frame((x,y) => plaid(x,y).map(v => v+63));
  const noisy = await frame((x,y) => plaid(x+1,y).map(v => v+((13*x+17*y)%15)-7));
  const current = await sharp(noisy).resize(147).jpeg({ quality:76 }).toBuffer();
  for (const now of [bright, current]) assert.deepEqual(await compareAppearance(ref,now,ref,whole), []);
});

test("ignores weak signals, tiny regions and bad boxes, and refuses non-image inputs", async () => {
  const noise = await frame((x,y) => [120+(x*y)%15,126,126]);
  const plain = await frame(() => [120,120,120]);
  assert.deepEqual(await compareAppearance(noise,plain,noise,whole), []);
  const ref = await frame(plaid);
  const cases = [[0,0,.04,.05],[-1,0,1,1],[0,0,1],[1,.5,0,.2],[0,0,NaN,1]];
  assert.deepEqual(await compareAppearance(ref,plain,ref,cases.map(box=>({id:"ignored",box}))), []);
  await assert.rejects(compareAppearance(ref,"image.png",ref,whole),/buffer/);
  await assert.rejects(compareAppearance(ref,Buffer.from("x"),ref,whole));
  await assert.rejects(compareAppearance(ref,plain,ref,Array(49).fill(whole[0])),/48/);
});
