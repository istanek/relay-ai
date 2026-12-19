// The Relay mark on a solid field, with enough space for the 16px taskbar icon.
//
// Windows reads PNG-compressed entries inside an .ico since Vista, so the file
// is just a small header pointing at one PNG per size. No image tooling.

import { createCanvas, Path2D } from "@napi-rs/canvas";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [256, 128, 64, 48, 32, 16];

const RELAY = "M1 7h12l7 8-7 8H1l7-8zM16 7h6l7 8-7 8h-6l7-8z";

function draw(size) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");

  const radius = size * 0.22;
  ctx.beginPath();
  ctx.moveTo(radius, 0);
  ctx.arcTo(size, 0, size, size, radius);
  ctx.arcTo(size, size, 0, size, radius);
  ctx.arcTo(0, size, 0, 0, radius);
  ctx.arcTo(0, 0, size, 0, radius);
  ctx.closePath();
  ctx.fillStyle = "#af3e20";
  ctx.fill();

  const scale = (size * .78) / 30;
  ctx.save();
  ctx.translate((size - 30 * scale) / 2, (size - 30 * scale) / 2);
  ctx.scale(scale, scale);
  ctx.fillStyle = "#fcfbf7";
  ctx.fill(new Path2D(RELAY));
  ctx.restore();

  return canvas.toBuffer("image/png");
}

const pngs = SIZES.map((size) => ({ size, data: draw(size) }));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // 1 = icon
header.writeUInt16LE(pngs.length, 4);

const entries = [];
let offset = 6 + pngs.length * 16;
for (const { size, data } of pngs) {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0); // 0 means 256
  entry.writeUInt8(size >= 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2); // palette
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(offset, 12);
  entries.push(entry);
  offset += data.length;
}

mkdirSync(join(root, "build"), { recursive: true });
const ico = join(root, "build", "icon.ico");
writeFileSync(ico, Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]));

mkdirSync(join(root, "public"), { recursive: true });
writeFileSync(join(root, "public", "icon.png"), pngs[0].data);
writeFileSync(join(root, "build", "icon.png"), draw(1024));

console.log(`wrote ${ico} (${SIZES.join(", ")}) and public/icon.png`);
