// Builds public/backgrounds/spark-light.webp, the light-appearance wallpaper, from the RTX Spark key visual
// (nvidia-rtx-spark-key-visual-extended-16k.png, 15000x8438; not in the repository, 128 MB):
//
//   Q=92 node scripts/make-light-wallpaper.mjs <key-visual.png> public/backgrounds/spark-light.webp [preview.png]
//
// The laptop, its rim glow, the floor circuit traces and the shadow form one region. Inside it the plate is a
// soft light-source glow plus a harmonic (Laplace) correction that meets the surrounding backdrop exactly at the
// edge, so no silhouette survives. Outside it every original pixel stays. Geometry is in 2000x1125 preview
// coordinates of the key visual; the output is 3840x2160.
import sharp from "sharp";
sharp.cache(false);
const [src, out, preview, overlay] = process.argv.slice(2);
if (!src || !out) { console.error("usage: node scripts/make-light-wallpaper.mjs <key-visual.png> <out.webp> [preview.png] [overlay.png]"); process.exit(2); }
const OW = Number(process.env.OW || 3840), OH = Math.round(OW * 9 / 16);
const SW = 960, SH = 540, k = SW / 2000; // solve resolution
const t0 = Date.now(), lap = m => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
// The render has a dark vignette rim on the top 8 rows and the right 14 columns: crop it before scaling.
const big = await sharp(src, { limitInputPixels: false }).removeAlpha().extract({ left: 0, top: 8, width: 14984, height: 8430 })
  .resize(OW, OH, { fit: "cover", kernel: "lanczos3" }).raw().toBuffer();
const small = await sharp(big, { raw: { width: OW, height: OH, channels: 3 } }).resize(SW, SH).raw().toBuffer();
lap("decoded");
const N = SW * SH;
const inPoly = (poly, x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
const M = Number(process.env.MARGIN || 22); // margin around the body: its rim highlight goes too
const LAPTOP = [[268 - M, 388 - M], [688 - M, 388 - M], [688 - M, 336 - M], [1320 + M, 336 - M], [1320 + M, 388 - M], [1737 + M, 388 - M], [1737 + M, 418], [1364 + M, 742], [1364 + M, 790], [632 - M, 790], [632 - M, 742], [268 - M, 420]];
const FLOOR = [[222, 728], [1660, 728], [1795, 782], [1812, 900], [1812, 1130], [400, 1130], [300, 992], [232, 948]];
const mask = new Uint8Array(N);
for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) { const px = (x + .5) / k, py = (y + .5) / k; mask[y * SW + x] = inPoly(LAPTOP, px, py) || inPoly(FLOOR, px, py) ? 1 : 0; }
// --- helpers ---
const boxPass = (srcA, ch, r, horizontal) => {
  const dst = new Float32Array(srcA.length), len = horizontal ? SW : SH, lines = horizontal ? SH : SW, span = 2 * r + 1;
  for (let line = 0; line < lines; line++) for (let c = 0; c < ch; c++) {
    const at = i => ((horizontal ? line * SW + i : i * SW + line) * ch + c);
    let sum = 0; for (let i = -r; i <= r; i++) sum += srcA[at(Math.min(len - 1, Math.max(0, i)))];
    for (let i = 0; i < len; i++) { dst[at(i)] = sum / span; sum += srcA[at(Math.min(len - 1, i + r + 1))] - srcA[at(Math.max(0, i - r))]; }
  }
  return dst;
};
const blur = (v, ch, sigma) => { const r = Math.max(1, Math.round(Math.sqrt(4 * sigma * sigma + 1) / 2)); let o = Float32Array.from(v); for (let p = 0; p < 3; p++) { o = boxPass(o, ch, r, true); o = boxPass(o, ch, r, false); } return o; };
// Light-source prior: brighter towards the centre where the backlight was.
const GLOW = Number(process.env.GLOW || 22);
const prior = (px, py) => GLOW * Math.exp(-(((px - 1000) / 560) ** 2 + ((py - 610) / 300) ** 2));
// --- boundary values from a softened original (a bright trace touching the edge must not become a streak) ---
const soft = blur(Float32Array.from(small), 3, 8 * k);
const d = new Float32Array(N * 3);
for (let p = 0; p < N; p++) { const g = prior(((p % SW) + .5) / k, (Math.floor(p / SW) + .5) / k); for (let c = 0; c < 3; c++) d[p * 3 + c] = soft[p * 3 + c] - g; }
// Initial guess inside: normalized convolution of the outside, then SOR on Laplace's equation.
{
  const w = new Float32Array(N), pre = new Float32Array(N * 3);
  for (let p = 0; p < N; p++) { w[p] = 1 - mask[p]; for (let c = 0; c < 3; c++) pre[p * 3 + c] = d[p * 3 + c] * w[p]; }
  const P = blur(pre, 3, 60 * k), W = blur(w, 1, 60 * k);
  for (let p = 0; p < N; p++) if (mask[p]) for (let c = 0; c < 3; c++) d[p * 3 + c] = W[p] > 1e-4 ? P[p * 3 + c] / W[p] : 200;
}
const unknown = []; for (let p = 0; p < N; p++) if (mask[p]) unknown.push(p);
const red = unknown.filter(p => ((p % SW) + Math.floor(p / SW)) % 2 === 0), black = unknown.filter(p => ((p % SW) + Math.floor(p / SW)) % 2 === 1);
const omega = 1.96, ITER = Number(process.env.ITER || 1500);
const nb = p => { const x = p % SW, y = (p - x) / SW; return [x > 0 ? p - 1 : p + 1, x < SW - 1 ? p + 1 : p - 1, y > 0 ? p - SW : p + SW, y < SH - 1 ? p + SW : p - SW]; };
const nbr = new Int32Array(N * 4); for (const p of unknown) nbr.set(nb(p), p * 4);
let delta = 0;
for (let it = 0; it < ITER; it++) {
  delta = 0;
  for (const set of [red, black]) for (const p of set) {
    const a = nbr[p * 4], b = nbr[p * 4 + 1], cc = nbr[p * 4 + 2], e = nbr[p * 4 + 3];
    for (let c = 0; c < 3; c++) { const i = p * 3 + c, target = (d[a * 3 + c] + d[b * 3 + c] + d[cc * 3 + c] + d[e * 3 + c]) / 4, step = omega * (target - d[i]); d[i] += step; delta = Math.max(delta, Math.abs(step)); }
  }
}
lap(`solved ${unknown.length} px, last max step ${delta.toFixed(4)}`);
// Feather: 1 inside, fading out over ~16 preview px outside; outside the region d is the softened original.
const mf = blur(Float32Array.from(mask), 1, 7 * k);
const m = new Float32Array(N); for (let p = 0; p < N; p++) m[p] = mask[p] ? 1 : Math.min(1, mf[p] * 2);
// --- compose at full resolution (bilinear upsampling of the smooth fields) ---
const sample = (arr, ch, fx, fy, c) => {
  const x = Math.min(SW - 1.001, Math.max(0, fx)), y = Math.min(SH - 1.001, Math.max(0, fy)), x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const v = (xx, yy) => arr[(yy * SW + xx) * ch + c];
  return (v(x0, y0) * (1 - tx) + v(x0 + 1, y0) * tx) * (1 - ty) + (v(x0, y0 + 1) * (1 - tx) + v(x0 + 1, y0 + 1) * tx) * ty;
};
const final = Buffer.alloc(OW * OH * 3); let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const sx = SW / OW;
for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
  const fx = (x + .5) * sx - .5, fy = (y + .5) * sx - .5, mm = sample(m, 1, fx, fy, 0), p = y * OW + x;
  if (mm <= 0) { for (let c = 0; c < 3; c++) final[p * 3 + c] = big[p * 3 + c]; continue; }
  const g = prior((x + .5) / OW * 2000, (y + .5) / OH * 1125), noise = (rnd() + rnd() - 1) * 1.6 * mm;
  for (let c = 0; c < 3; c++) final[p * 3 + c] = Math.max(0, Math.min(255, Math.round(big[p * 3 + c] * (1 - mm) + (sample(d, 3, fx, fy, c) + g) * mm + noise)));
}
lap("composed");
const image = () => sharp(final, { raw: { width: OW, height: OH, channels: 3 } });
await image().webp({ quality: Number(process.env.Q || 92), effort: 6, smartSubsample: true }).toFile(out);
if (process.env.FULLPNG) await image().png().toFile(process.env.FULLPNG);
if (preview) await image().resize(2000).png().toFile(preview);
if (overlay) {
  const pts = poly => poly.map(([x, y]) => `${x},${y}`).join(" ");
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1125"><polygon points="${pts(LAPTOP)}" fill="none" stroke="#f00" stroke-width="2"/><polygon points="${pts(FLOOR)}" fill="none" stroke="#00f" stroke-width="2"/></svg>`);
  await sharp(big, { raw: { width: OW, height: OH, channels: 3 } }).resize(2000, 1125).composite([{ input: svg }]).png().toFile(overlay);
}
lap("wrote " + out);
