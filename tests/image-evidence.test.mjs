import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, truncateSync, utimesSync } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import sharp from "sharp";
import { tempWorkspace } from "./helpers.mjs";
import { attachmentImageEvidence, MAX_IMAGE_EVIDENCE_BYTES, readImageEvidence } from "../lib/tools/imageEvidence.ts";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
function workspace() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); return temp.path; }
const image = (width = 80, height = 40, format = "png") => sharp({ create: { width, height, channels: 4, background: "#3265c8" } }).toFormat(format).toBuffer();

test("image evidence decodes supported pixels, bounds model dimensions and leaves binary data out of metadata", async () => {
  const root = workspace();
  for (const format of ["png", "jpeg", "gif", "webp"]) {
    const bytes = await image(2400, 1200, format), path = `sample.${format}`;
    writeFileSync(join(root, path), bytes);
    const evidence = await readImageEvidence(path, root);
    assert.deepEqual([evidence.metadata.width, evidence.metadata.height], [2400, 1200]);
    assert.deepEqual([evidence.metadata.viewedWidth, evidence.metadata.viewedHeight], [1536, 768]);
    assert.equal(evidence.metadata.resized, true); assert.equal(evidence.attachment.mime, "image/webp");
    assert.ok(!JSON.stringify(evidence.metadata).includes("base64"));
    const wirePixels = Buffer.from(evidence.attachment.data.split(",")[1], "base64"), decoded = await sharp(wirePixels).metadata();
    assert.equal(decoded.width, 1536); assert.equal(decoded.height, 768);
    const { data } = await sharp(wirePixels).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.ok(Math.abs(data[0] - 50) < 8 && Math.abs(data[1] - 101) < 8 && Math.abs(data[2] - 200) < 8, "Actual blue pixels reach the model image");
  }
});

test("image evidence rejects workspace escapes, symlink escapes, unsupported/corrupt/mismatched content and oversized files", async () => {
  const root = workspace(), outside = workspace(); const bytes = await image();
  writeFileSync(join(outside, "outside.png"), bytes); symlinkSync(outside, join(root, "escape"), "junction");
  for (const path of [join(outside, "outside.png"), "escape/outside.png", "../outside.png", "https://example.com/image.png", "file:///image.png"]) await assert.rejects(readImageEvidence(path, root), /workspace|local image/);
  writeFileSync(join(root, "vector.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(root, "corrupt.png"), Buffer.from("not a picture"));
  writeFileSync(join(root, "wrong.jpg"), bytes);
  for (const path of ["vector.svg", "corrupt.png", "wrong.jpg"]) await assert.rejects(readImageEvidence(path, root), /supports|decoded|match/);
  writeFileSync(join(root, "too-big.png"), "x"); truncateSync(join(root, "too-big.png"), MAX_IMAGE_EVIDENCE_BYTES + 1);
  await assert.rejects(readImageEvidence("too-big.png", root), /24 MiB/);
  mkdirSync(join(root, "folder.png")); await assert.rejects(readImageEvidence("folder.png", root), /changed|file/i);
});

test("image evidence rejects pixel bombs, malformed image attachments and cancelled requests", async () => {
  const root = workspace();
  writeFileSync(join(root, "too-many-pixels.png"), await image(10000, 4100));
  await assert.rejects(readImageEvidence("too-many-pixels.png", root), /decoded safely/);
  const png = await image(), attachment = { name: "input.png", kind: "image", mime: "image/png", data: `data:image/png;base64,${png.toString("base64")}` };
  const normalized = await attachmentImageEvidence(attachment); assert.equal(normalized.metadata.width, 80);
  for (const data of ["https://example.com/image.png", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64,abc"]) await assert.rejects(attachmentImageEvidence({ ...attachment, data }), /local|base64/);
  writeFileSync(join(root, "input.png"), png); const controller = new AbortController(); controller.abort(new Error("Fixture cancellation"));
  await assert.rejects(readImageEvidence("input.png", root, controller.signal), /Fixture cancellation/);
});

test("a settling file timestamp is re-read, but changed bytes and persistent changes are rejected", async t => {
  const root = workspace(), target = join(root, "settling.png"), png = await image();
  writeFileSync(target, png);
  const probe = await open(target, "r"), prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const original = prototype.read;
  let mode = "timestamp", reads = 0;
  t.mock.method(prototype, "read", async function (...args) {
    const result = await original.apply(this, args);
    reads++;
    if (reads === 1 && mode === "content") {
      const different = Buffer.from(png); different[50] ^= 1;
      writeFileSync(target, different);
    }
    if (reads === 1 || mode === "continuous") {
      const changed = new Date(Date.now() + reads * 1000);
      utimesSync(target, changed, changed);
    }
    return result;
  });
  const result = await readImageEvidence("settling.png", root);
  assert.equal(result.metadata.sha256, createHash("sha256").update(png).digest("hex"));
  assert.equal(reads, 4, "two complete reads including EOF, not an ignored timestamp check");
  for (mode of ["content", "continuous"]) {
    writeFileSync(target, png); reads = 0;
    await assert.rejects(readImageEvidence("settling.png", root), /changed while being read/);
    assert.ok(reads <= 6, "at most three bounded reads; no indefinite retry");
  }
});
