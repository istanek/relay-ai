import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { comparePixels } from "../skills/relay-blender/photo_evidence.mjs";

const black = [0,0,0], white = [255,255,255];
const identical = { colorError: 0, edgeError: 0, regions: [] };
function image(pixel, width = 256, height = 256) {
  const data = Buffer.alloc(3 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x,y), 3 * (y * width + x));
  }
  return sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer();
}
const boundary = offset => image(x => x < offset ? black : white);

test("identical pixels and EXIF-oriented copies match without reporting repair regions", async () => {
  const source = await image((x,y) => x < 42 && y > 80 ? [100,140,200] : black, 132, 197);
  assert.deepEqual(await comparePixels(source, source), identical);
  const oriented = await sharp(source).withMetadata({ orientation: 6 }).png().toBuffer();
  const upright = await sharp(source).rotate(90).png().toBuffer();
  assert.deepEqual(await comparePixels(oriented, upright), identical);
  assert.ok((await comparePixels(source, upright)).edgeError > .5);
});

test("flat colors have no edges, while absent structure is a full edge mismatch in either direction", async () => {
  const dark = await image(() => black), light = await image(() => white), split = await boundary(128);
  assert.deepEqual(await comparePixels(dark, dark), identical);
  const flat = await comparePixels(dark, light);
  assert.equal(flat.edgeError, 0);
  assert.equal(flat.colorError, 1);
  assert.equal(flat.regions.length, 5);
  for (const [a,b] of [[dark,split],[split,dark]]) {
    const metrics = await comparePixels(a, b);
    assert.equal(metrics.edgeError, 1);
    assert.equal(metrics.colorError, .5);
  }
});

test("symmetric edge distance tolerates jitter, grows with displacement and rejects perpendicular edges", async () => {
  const ref = await boundary(96), shifted = await boundary(104);
  const near = await comparePixels(ref, await boundary(97));
  const mid = await comparePixels(ref, shifted), reverse = await comparePixels(shifted, ref);
  const far = await comparePixels(ref, await boundary(152));
  assert.equal(near.edgeError, 0);
  assert.ok(mid.edgeError > .2 && mid.edgeError < .8);
  assert.equal(mid.edgeError, reverse.edgeError);
  assert.equal(mid.colorError, reverse.colorError);
  assert.ok(near.colorError < mid.colorError && mid.colorError < far.colorError);
  assert.equal(far.edgeError, 1);
  const cross = await image((_,y) => y < 96 ? black : white);
  assert.equal((await comparePixels(ref, cross)).edgeError, 1);
  const opposite = await image(x => x < 96 ? white : black);
  assert.equal((await comparePixels(ref, opposite)).edgeError, 0);
  assert.equal((await comparePixels(await boundary(3), await boundary(253))).edgeError, 1);
});

test("reports the worst five disjoint regions, normalized top-left coordinates and their sRGB colors", async () => {
  const ref = await image(() => [10,20,30]);
  const preview = await image((x,y) => {
    if (y >= 192 && y < 224 && x >= 64 && x < 96) return [255,255,255];
    if (y < 32) return [20 + Math.floor(x / 32), 30, 40];
    return [10,20,30];
  });
  const result = await comparePixels(ref, preview);
  assert.deepEqual(Object.keys(result).sort(), ["colorError", "edgeError", "regions"]);
  assert.equal(result.regions.length, 5);
  const first = result.regions[0];
  assert.deepEqual(first.box, [250,750,375,875]);
  assert.equal(first.reference, "#0a141e");
  assert.equal(first.preview, "#ffffff");
  assert.ok(Math.abs(first.error - 235 / 255) < .00001);
  const boxes = [];
  for (const region of result.regions) {
    assert.deepEqual(Object.keys(region).sort(), ["box","error","preview","reference"]);
    assert.ok(region.error <= (boxes.length ? result.regions[boxes.length - 1].error : 1));
    const [l,t,r,b] = region.box;
    assert.ok(0 <= l && l < r && r <= 1000 && 0 <= t && t < b && b <= 1000);
    for (const [x,y,u,v] of boxes) assert.ok(l >= u || r <= x || t >= v || b <= y);
    boxes.push(region.box);
  }
});

test("compares visible pixels across sizes, grayscale and transparency", async () => {
  const flat = await image(() => [128,128,128], 32, 24);
  const gray = await sharp(flat).greyscale().png().toBuffer();
  const transparent = await sharp({ create: { width: 512, height: 384, channels: 4, background: "#ffaabb00" } }).png().toBuffer();
  assert.deepEqual(await comparePixels(gray, transparent), identical);
  const large = await image(x => x < 512 ? black : white, 1024, 512);
  const smaller = await comparePixels(large, await boundary(128));
  assert.ok(smaller.colorError < .005 && smaller.edgeError < .05);
});

test("rejects paths, malformed payloads, unsupported formats and oversized bytes", async () => {
  const valid = await boundary(100);
  for (const invalid of ["photo.png", { path: "photo.png" }, Buffer.alloc(0), Buffer.alloc(24 * 1024 ** 2 + 1)]) {
    await assert.rejects(comparePixels(invalid, valid), /photo bytes/);
  }
  await assert.rejects(comparePixels(valid, Buffer.from("invalid image")));
  await assert.rejects(comparePixels(await sharp(valid).tiff().toBuffer(), valid), /Unsupported/);
});
