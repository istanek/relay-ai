// The app icon, drawn from the same glyph the UI uses rather than fetched from
// anywhere: lib/client/icons.ts `spark`, on the prism wash off the top of the page.
//
// Windows reads PNG-compressed entries inside an .ico since Vista, so the file
// is just a small header pointing at one PNG per size. No image tooling.

import { createCanvas, Path2D } from "@napi-rs/canvas";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [256, 128, 64, 48, 32, 16];

/** lib/client/icons.ts, ICONS.spark - a four-pointed star with a smaller one beside it. */
const SPARK =
  "M12 2.6l1.9 5.9 5.9 1.9-5.9 1.9L12 18.2l-1.9-5.9-5.9-1.9 5.9-1.9L12 2.6Zm6.6 11.4.85 2.65 2.65.85-2.65.85-.85 2.65-.85-2.65-2.65-.85 2.65-.85.85-2.65Z";

function draw(size) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");

  // The four washes from spark.css, flattened onto one square.
  const base = ctx.createLinearGradient(0, 0, size, size);
  base.addColorStop(0, "#4c8cff");
  base.addColorStop(0.55, "#8b6fe0");
  base.addColorStop(1, "#c07ad8");

  const radius = size * 0.22;
  ctx.beginPath();
  ctx.moveTo(radius, 0);
  ctx.arcTo(size, 0, size, size, radius);
  ctx.arcTo(size, size, 0, size, radius);
  ctx.arcTo(0, size, 0, 0, radius);
  ctx.arcTo(0, 0, size, 0, radius);
  ctx.closePath();
  ctx.fillStyle = base;
  ctx.fill();

  // The glyph is on a 24x24 grid, inset so it does not touch the corners.
  const scale = (size * 0.66) / 24;
  ctx.save();
  ctx.translate((size - 24 * scale) / 2, (size - 24 * scale) / 2);
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fill(new Path2D(SPARK));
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
