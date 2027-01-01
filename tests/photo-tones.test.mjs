import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { assessTones, comparePixels, estimateTones } from "../skills/relay-blender/photo_evidence.mjs";

const size = 256;
const gray = v => [v,v,v];
function image(pixel) {
  const data = Buffer.alloc(3 * size * size);
  for (let p = 0; p < size * size; p++) data.set(pixel(p % size, Math.floor(p / size)), 3 * p);
  return sharp(data, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
}
const flat = value => image(() => gray(value));
const map = (names = ["oak"], owner = () => 0) => ({
  names, indices: Array.from({ length: size * size }, (_, p) => owner(p % size, Math.floor(p / size))),
});
const neutral = { exposure: 0, gains: {} };

test("registered views contribute to the same finishes even when material indices differ", async () => {
  const preview = await flat(130);
  const reference = await image(x => x < 128 ? [162,130,105] : [107,130,165]);
  const first = map(["linen","oak"], x => x < 128 ? 0 : 1);
  const reversed = map(["oak","linen"], x => x < 128 ? 1 : 0);
  const a = await estimateTones(reference, preview, first);
  const b = await estimateTones(reference, preview, first, { reference, preview, ownership:reversed });
  assert.deepEqual(b, a);
  const c = await estimateTones(preview, preview, first, { reference, preview, ownership:reversed });
  assert.ok(c.gains.linen[0] > c.gains.linen[2]);
  assert.ok(c.gains.oak[0] < c.gains.oak[2]);
  const d = await estimateTones(preview, preview, first, { reference, preview, ownership:map([],()=>-1) });
  assert.deepEqual(d,neutral);
});

test("exposure uses robust midtones and leaves matched materials unchanged", async () => {
  const baseline = await flat(130), lighter = await flat(150);
  const target = await image(x => gray(x < 48 ? 40 : 150));
  const result = await estimateTones(target, baseline, map());
  assert.deepEqual(result, await estimateTones(lighter, baseline, map()));
  assert.ok(result.exposure > .4 && result.exposure < .6);
  assert.deepEqual(result.gains, {});
  assert.equal((await estimateTones(baseline, lighter, map())).exposure, -result.exposure);
  assert.deepEqual(await estimateTones(baseline, baseline, map()), neutral);
});

test("row-major ownership separates casts and disregards unknown, tiny and clipped regions", async () => {
  const ownership = map(["linen", "wall", "pin", "glare"], (x,y) => {
    if (y < 20) return -1;
    if (x > 248 && y > 248) return 2;
    if (x < 32) return 3;
    return y < 128 ? 0 : 1;
  });
  const target = await image((x,y) => x < 32 ? gray(255) : y < 128 ? [162,130,105] : [107,130,165]);
  const preview = await flat(130);
  const { gains, exposure } = await estimateTones(target, preview, ownership);
  assert.deepEqual(Object.keys(gains), ["linen","wall"]);
  assert.ok(gains.linen[0] > gains.linen[1] && gains.linen[1] > gains.linen[2]);
  assert.ok(gains.wall[0] < gains.wall[1] && gains.wall[1] < gains.wall[2]);
  assert.ok(Math.abs(exposure) < .3);
  for (const rgb of Object.values(gains)) {
    assert.ok(Math.max(...rgb) / Math.min(...rgb) <= 1.48);
  }
  assert.deepEqual(await estimateTones(target, preview, map([], () => -1)), neutral);
  assert.deepEqual(await estimateTones(await flat(0), preview, map()), neutral);
  assert.deepEqual(await estimateTones(await flat(255), preview, map()), neutral);
});

test("sparse evidence cannot drive exposure and extreme corrections are bounded", async () => {
  const dark = await flat(30), bright = await flat(230);
  const small = map(["__proto__"], (x,y) => x < 28 && y < 28 ? 0 : -1);
  const patch = await estimateTones(bright, dark, small);
  assert.equal(patch.exposure, 0);
  assert.deepEqual(Object.keys(patch.gains), ["__proto__"]);
  assert.deepEqual(patch.gains["__proto__"], gray(2));
  assert.deepEqual(await estimateTones(bright, dark, map()), { exposure: 1.25, gains: { oak: gray(2) } });
  assert.deepEqual(await estimateTones(dark, bright, map()), { exposure: -1.25, gains: { oak: gray(.5) } });
});

test("opposing shifts on equally supported materials leave global exposure alone", async () => {
  const target = await image(x => gray(x < 128 ? 160 : 110));
  const preview = await image(x => gray(x < 128 ? 110 : 160));
  const result = await estimateTones(target, preview, map(["left","right"], x => x < 128 ? 0 : 1));
  assert.equal(result.exposure, 0);
  assert.ok(result.gains.left[0] > 1 && result.gains.right[0] < 1);
});

test("per-material corrections follow EXIF orientation before sampling", async () => {
  const target = await image(x => x < 128 ? gray(100) : gray(155));
  const oriented = await sharp(target).withMetadata({ orientation: 6 }).png().toBuffer();
  const upright = await sharp(target).rotate(90).png().toBuffer();
  const ownership = map(["top","bottom"], (_,y) => y < 128 ? 0 : 1);
  const preview = await flat(130);
  const result = await estimateTones(oriented, preview, ownership);
  assert.deepEqual(result, await estimateTones(upright, preview, ownership));
  assert.ok(result.gains.top[0] < 1 && result.gains.bottom[0] > 1);
});

test("tone assessment rejects ties, insufficient improvements and regressions", async () => {
  const target = await flat(150), baseline = await flat(60);
  const same = await assessTones(target, baseline, baseline);
  assert.equal(same.accept, false);
  assert.match(same.reasons.join(" "), /color improvement/);
  assert.deepEqual(same.before, same.after);
  assert.equal(same.worstRegression, 0);
  assert.equal((await assessTones(target, baseline, await flat(61))).accept, false);
  assert.equal((await assessTones(target, target, baseline)).accept, false);
  const better = await assessTones(target, baseline, target);
  assert.equal(better.accept, true);
  assert.deepEqual(better.reasons, []);
  assert.deepEqual(better.after, { colorError: 0, edgeError: 0, p95: 0 });
  assert.equal(better.before.p95, better.before.colorError);
  const observed = await comparePixels(target, baseline);
  assert.equal(better.before.colorError, observed.colorError);
  assert.equal(better.before.edgeError, observed.edgeError);
});

test("worst tile catches local regressions even below the 95th percentile", async () => {
  const scene = (tile, rest) => image((x,y) => gray(x < 32 && y < 32 ? tile : rest));
  const target = await scene(70,170), baseline = await scene(70,130);
  const strong = await assessTones(target, baseline, await scene(84,170));
  assert.equal(strong.accept, true);
  assert.equal(strong.after.p95, 0);
  assert.equal(strong.worstRegression, .0549);
  const excessive = await assessTones(target, baseline, await scene(86,170));
  const slight = await assessTones(target, await scene(70,165), await scene(84,170));
  for (const result of [excessive, slight]) {
    assert.equal(result.accept, false);
    assert.deepEqual(result.reasons, ["Local color regression"]);
  }
});

test("edge tolerance only relaxes for a substantial color improvement", async () => {
  const stripes = (bias, shift) => image(x => {
    const column = x >= 128 && x < 128 + shift ? 7 : Math.floor(x / 16);
    return gray((column % 2 ? 90 : 175) + bias);
  });
  const target = await stripes(0,0), shifted = await stripes(0,3);
  const baseline = await stripes(35,0);
  const strong = await assessTones(target, baseline, shifted);
  assert.ok(strong.after.edgeError > .003 && strong.after.edgeError < .008);
  assert.equal(strong.accept, true);
  const slight = await assessTones(target, await stripes(5,0), shifted);
  assert.deepEqual(slight.reasons, ["Higher edge error"]);
  const excessive = await assessTones(target, baseline, await stripes(0,4));
  assert.deepEqual(excessive.reasons, ["Higher edge error"]);
});

test("new contours cannot be hidden by a much better mean color", async () => {
  const target = await flat(128), baseline = await flat(65);
  const adjusted = await image(x => gray(x < 128 ? 108 : 148));
  const decision = await assessTones(target, baseline, adjusted);
  assert.ok(decision.after.colorError < decision.before.colorError);
  assert.equal(decision.after.edgeError, 1);
  assert.equal(decision.accept, false);
  assert.deepEqual(decision.reasons, ["Higher edge error"]);
});

test("rejects malformed or ambiguous ownership and untrusted image inputs", async () => {
  const image = await flat(126);
  const { indices } = map();
  for (const bad of [null, {}, { names: [], indices }, { names: [null], indices },
    { names: [" "], indices }, { names: ["oak","oak"], indices }, { names: ["oak"], indices: indices.slice(1) },
    ...[-2,1.5,NaN,"0"].map(value => ({ names: ["oak"], indices: indices.with(-1, value) }))]) {
    await assert.rejects(estimateTones(image, image, bad), /material/);
  }
  await assert.rejects(estimateTones("photo.png", image, map()), /photo bytes/);
  await assert.rejects(assessTones(image, image, Buffer.alloc(0)), /photo bytes/);
});
