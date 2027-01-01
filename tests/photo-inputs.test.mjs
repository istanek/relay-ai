import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { dimensions, planImage } from "../skills/relay-blender/photo_inputs.mjs";

const chain = { id: "Jídelna 1", segmentsMm: [800, 150.25, 300.5], totalMm: 1250.75 };
const encode = chains => Buffer.from(JSON.stringify({ chains, source: "private.pdf", sha256: "hidden" }));

test("dimension chains keep only the independent total, segment lengths and id", () => {
  const record = encode([{ ...chain, probe: { objects: ["private"] }, note: "hidden", toleranceMm: 100 }]);
  assert.deepEqual(dimensions(record), [chain]);
  for (const change of [{ id: "../source" }, { totalMm: 1251, toleranceMm: 100 },
    { segmentsMm: [0, chain.totalMm] }, { segmentsMm: ["1250.75"] },
    { segmentsMm: Array(64).fill(1), totalMm: 64 }, { segmentsMm: [1e7], totalMm: 1e7 }]) {
    assert.throws(() => dimensions(encode([{ ...chain, ...change }])));
  }
  for (const input of ["file.json", Buffer.from("private data"), Buffer.alloc(131073), encode([]),
    encode([chain,chain]), encode(Array.from({ length: 33 }, (_,i) => ({ ...chain, id: String(i) })))]) {
    assert.throws(() => dimensions(input), error => !error.message.includes("private"));
  }
  assert.throws(() => dimensions(Buffer.concat([encode([chain]),Buffer.alloc(256*1024,32)])), /256 KiB/);
});

// Two vector pages. The second page has a red left half and a clockwise PDF rotation.
function drawing(action = "") {
  const stream = "1 0 0 rg 0 0 100 100 re f\n";
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${action} >>`,
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 100] /Resources << >> >>",
    "<< /Type /Page /Parent 2 0 R >>",
    "<< /Type /Page /Parent 2 0 R /Rotate 90 /Contents 5 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.7\n";
  let table = "0000000000 65535 f \n";
  objects.forEach((obj,i) => {
    table += String(pdf.length).padStart(10,"0")+" 00000 n \n";
    pdf += `${i+1} 0 obj\n${obj}\nendobj\n`;
  });
  return Buffer.from(pdf+`xref\n0 6\n${table}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

test("local sheet selection composes PDF rotation with the requested clockwise rotation", async () => {
  const original = drawing();
  for (const [rotation,width,height,red] of [[0,1100,2200,true],[90,2200,1100,false],[270,2200,1100,true]]) {
    const png = await planImage(original,2,rotation);
    assert.ok(Buffer.isBuffer(png));
    assert.equal(png.toString("ascii",1,4),"PNG");
    const img = await loadImage(png);
    assert.deepEqual([img.width,img.height],[width,height]);
    const ctx = createCanvas(8,8).getContext("2d");
    ctx.drawImage(img,0,0,8,8);
    const pixel = (x,y) => Array.from(ctx.getImageData(x,y,1,1).data);
    assert.deepEqual(pixel(1,1), red ? [255,0,0,255] : [255,255,255,255]);
    assert.deepEqual(pixel(6,6), red ? [255,255,255,255] : [255,0,0,255]);
  }
  assert.deepEqual(original,drawing());
});

test("sheet rendering rejects paths, invalid page numbers, unsafe sizes and active documents", async () => {
  const oversized = Buffer.alloc(32*1024*1024 + 1);
  oversized.write("%PDF-1.7\n");
  oversized.write("%%EOF",oversized.length-5);
  await assert.rejects(planImage(oversized,1,0), /32 MiB/);
  for (const args of [["sheet.pdf",1,0], [drawing(),0,0], [drawing(),1,45],
    [Buffer.alloc(24*1024*1024+1),1,0], [drawing(),3,0],
    [drawing("/OpenAction << /S /JavaScript /JS (void 0) >>"),1,0]]) {
    await assert.rejects(planImage(...args));
  }
});
