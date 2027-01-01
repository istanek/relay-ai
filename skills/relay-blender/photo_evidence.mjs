import sharp from "sharp";

// Both axes refer to fractions of the original oriented frame. No cropping or registration.
const SIDE = 256, TILE = 32, RADIUS = 16, TOLERANCE = 1.5;
const round = value => Number(value.toFixed(5));

async function frame(bytes) {
  // Passing a string to Sharp would open a file. Accept only bounded encoded pixel buffers.
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 24 * 1024 ** 2) {
    throw new Error("Expected encoded photo bytes up to 24 MiB.");
  }
  const input = sharp(bytes, { animated: false, failOn: "warning", limitInputPixels: 40_000_000 });
  const { format, width, height, orientation, autoOrient } = await input.metadata();
  if (!width || !height || !["png", "jpeg", "webp", "gif"].includes(format)) {
    throw new Error("Unsupported photo format.");
  }
  // Full-frame pre-extraction makes Sharp apply EXIF before resampling. Rotating
  // a resized image instead can shift a contour by half a sample.
  if (orientation > 1) input.rotate().extract({ left: 0, top: 0, ...autoOrient });
  return input.resize(SIDE, SIDE, { fit: "fill" }).toColourspace("srgb")
    .flatten({ background: "#808080" }).raw().toBuffer();
}

function meanColor(sums) {
  return "#" + sums.map(n => Math.round(n / (TILE * TILE)).toString(16).padStart(2, "0")).join("");
}

function colors(a, b, tileErrors) {
  const regions = [];
  let total = 0;
  for (let y = 0; y < SIDE; y += TILE) {
    for (let x = 0; x < SIDE; x += TILE) {
      const left = [0,0,0], right = [0,0,0];
      let delta = 0;
      for (let row = y; row < y + TILE; row++) {
        const start = 3 * (row * SIDE + x);
        for (let i = start; i < start + 3 * TILE; i++) {
          left[i % 3] += a[i];
          right[i % 3] += b[i];
          delta += Math.abs(a[i] - b[i]);
        }
      }
      total += delta;
      const error = delta / (3 * 255 * TILE * TILE);
      tileErrors?.push(error);
      // Avoid pointing the planner at a tile with just a rounding or compression difference.
      if (error <= 2 / 255) continue;
      const box = [x, y, x + TILE, y + TILE].map(n => n * 1000 / SIDE);
      regions.push({ box, reference: meanColor(left), preview: meanColor(right), error: round(error) });
    }
  }
  regions.sort((a, b) => b.error - a.error);
  return { colorError: round(total / (3 * 255 * SIDE * SIDE)), regions: regions.slice(0, 5) };
}

// Sobel gradients on the strongest channel retain edges even between colors of similar brightness.
function edges(rgb) {
  const size = SIDE * SIDE;
  const strength = new Float32Array(size), nx = new Float32Array(size), ny = new Float32Array(size);
  const candidates = [], indices = [];
  const stride = 3 * SIDE;
  for (let y = 1; y < SIDE - 1; y++) {
    for (let p = y * SIDE + 1; p < (y + 1) * SIDE - 1; p++) {
      let best = 0, dx = 0, dy = 0;
      for (let i = p * 3; i < p * 3 + 3; i++) {
        const top = i - stride, bottom = i + stride;
        const gx = rgb[top+3] - rgb[top-3] + 2 * (rgb[i+3] - rgb[i-3]) + rgb[bottom+3] - rgb[bottom-3];
        const gy = rgb[bottom-3] - rgb[top-3] + 2 * (rgb[bottom] - rgb[top]) + rgb[bottom+3] - rgb[top+3];
        const squared = gx * gx + gy * gy;
        if (squared > best) { best = squared; dx = gx; dy = gy; }
      }
      if (best < (4 * 18) ** 2) continue;
      strength[p] = Math.sqrt(best);
      nx[p] = dx / strength[p];
      ny[p] = dy / strength[p];
      candidates.push(p);
    }
  }
  // Suppress duplicate responses across the width of a blurred boundary.
  for (const p of candidates) {
    const x = Math.abs(nx[p]), y = Math.abs(ny[p]);
    const step = y < .4142 * x ? 1 : x < .4142 * y ? SIDE : SIDE + Math.sign(nx[p] * ny[p]);
    if (strength[p] > strength[p-step] && strength[p] >= strength[p+step]) indices.push(p);
    else nx[p] = ny[p] = 0;
  }
  return { nx, ny, indices };
}

// Nearest compatible contour first. A small dead zone absorbs resampling jitter.
// The cap keeps a single large displacement from dominating the entire frame.
function offsets() {
  const result = [];
  for (let y = -RADIUS; y <= RADIUS; y++) {
    for (let x = -RADIUS; x <= RADIUS; x++) {
      const distance = Math.hypot(x, y);
      if (distance < RADIUS) {
        result.push({ x, y, step: y * SIDE + x, cost: Math.max(0, distance - TOLERANCE) / (RADIUS - TOLERANCE) });
      }
    }
  }
  return result.sort((a, b) => a.cost - b.cost);
}
const neighbors = offsets();

function directedError(from, to) {
  let total = 0;
  for (const p of from.indices) {
    const x = p % SIDE, y = Math.floor(p / SIDE);
    let cost = 1;
    for (const offset of neighbors) {
      if (x + offset.x < 0 || x + offset.x >= SIDE || y + offset.y < 0 || y + offset.y >= SIDE) continue;
      const q = p + offset.step;
      // Either contrast polarity is valid, but a crossing line cannot replace this contour.
      if (Math.abs(from.nx[p] * to.nx[q] + from.ny[p] * to.ny[q]) < .8) continue;
      cost = offset.cost;
      break;
    }
    total += cost;
  }
  return total / from.indices.length;
}

function edgeError(a, b) {
  const error = a.indices.length && b.indices.length
    ? (directedError(a, b) + directedError(b, a)) / 2
    : Number(a.indices.length !== b.indices.length);
  return round(error);
}

/** Bounded symmetric image differences for prioritizing repairs. Neither score certifies geometric accuracy. */
export async function comparePixels(referenceBytes, previewBytes) {
  const reference = await frame(referenceBytes);
  const preview = await frame(previewBytes);
  return { ...colors(reference, preview), edgeError: edgeError(edges(reference), edges(preview)) };
}

// Each material index identifies the first visible surface in the oriented image.
function materialMap(ownership) {
  const { names, indices } = ownership ?? {};
  const size = SIDE * SIDE;
  if (!Array.isArray(names) || names.length > size || new Set(names).size !== names.length ||
      !(Array.isArray(indices) || indices instanceof Int32Array) || indices.length !== size) {
    throw new Error("Invalid material ownership map");
  }
  for (const name of names) {
    if (typeof name !== "string" || !name.trim()) throw new Error("Invalid material name");
  }
  const map = new Int32Array(size);
  for (let p = 0; p < size; p++) {
    const index = indices[p];
    if (!Number.isInteger(index) || index < -1 || index >= names.length) {
      throw new Error("Invalid material index");
    }
    map[p] = index;
  }
  return { names: names.slice(), map };
}

const linear = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
const luminance = (rgb, i) => .2126 * linear[rgb[i]] + .7152 * linear[rgb[i + 1]] + .0722 * linear[rgb[i + 2]];
const clamp = (x, bound) => Math.max(-bound, Math.min(bound, x));

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

function collectTones(reference, preview, map) {
  const groups = new Map();
  for (let p = SIDE; p < map.length - SIDE; p++) {
    const owner = map[p];
    // Discard ambiguous one-pixel borders, clipped highlights and deep shadows.
    if (owner < 0 || p % SIDE === 0 || p % SIDE === SIDE - 1 ||
        map[p - 1] !== owner || map[p + 1] !== owner || map[p - SIDE] !== owner || map[p + SIDE] !== owner) continue;
    const i = p * 3, a = luminance(reference, i), b = luminance(preview, i);
    if (Math.min(a, b) < .008 || Math.max(a, b) > .92) continue;
    let group = groups.get(owner);
    if (!group) {
      group = { stops: [], casts: [[], [], []] };
      groups.set(owner, group);
    }
    const stops = Math.log2(a / b);
    group.stops.push(stops);
    for (let c = 0; c < 3; c++) {
      const target = reference[i + c], actual = preview[i + c];
      if (Math.min(target, actual) > 12 && Math.max(target, actual) < 248) {
        group.casts[c].push(Math.log2(linear[target] / linear[actual]) - stops);
      }
    }
  }
  return groups;
}

function globalStops(fits) {
  // A small isolated patch should only change its own material.
  if (fits.reduce((sum, f) => sum + f.count, 0) < SIDE * SIDE / 20) return 0;
  const total = fits.reduce((sum, f) => sum + f.weight, 0);
  const sorted = fits.slice().sort((a, b) => a.stops - b.stops);
  let cumulative = 0, center = 0;
  for (const [i, fit] of sorted.entries()) {
    cumulative += fit.weight;
    if (cumulative < total / 2) continue;
    // At an exact split the two sides have equal support. Avoid bias toward darkening.
    center = cumulative === total / 2 ? (fit.stops + sorted[i + 1].stops) / 2 : fit.stops;
    break;
  }
  // Bound outliers around the weighted median before averaging the remaining evidence.
  return center + fits.reduce((sum, f) => sum + f.weight * clamp(f.stops - center, .5), 0) / total;
}

async function viewFits(referenceBytes, previewBytes, ownership) {
  const { names, map } = materialMap(ownership);
  const reference = await frame(referenceBytes);
  const preview = await frame(previewBytes);
  const fits = [];
  for (const [owner, group] of collectTones(reference, preview, map)) {
    const count = group.stops.length;
    if (count < 128) continue;
    const stops = median(group.stops);
    const deviation = median(group.stops.map(x => Math.abs(x - stops)));
    if (deviation > 1) continue;
    const weight = Math.min(count, 8192) / (1 + 4 * deviation);
    const casts = group.casts.map(samples => samples.length >= count / 2 ? median(samples) : 0);
    fits.push({ name: names[owner], count, weight, stops, casts });
  }
  return fits;
}

// Each first-hit buffer has its own indices. Join by material name and cap the
// influence of a second viewpoint where perspective or occlusion may differ.
function sharedFits(primary, other) {
  const materials = new Map(primary.map(f => [f.name, f]));
  for (const b of other) {
    const a = materials.get(b.name);
    if (!a) {
      materials.set(b.name, { ...b, weight: b.weight * .5 });
      continue;
    }
    const weight = Math.min(a.weight, b.weight) / (1 + (a.stops - b.stops) ** 2);
    const mix = (x, y) => (a.weight * x + weight * y) / (a.weight + weight);
    materials.set(a.name, { name: a.name, count: a.count + b.count, weight: a.weight + weight,
      stops: mix(a.stops, b.stops), casts: a.casts.map((x, i) => mix(x, b.casts[i])) });
  }
  return [...materials.values()];
}

/** Estimate one exposure and one set of material multipliers for all registered cameras. */
export async function estimateTones(referenceBytes, previewBytes, ownership, alternate) {
  const primary = await viewFits(referenceBytes, previewBytes, ownership);
  const fits = alternate ? sharedFits(primary, await viewFits(
    alternate.reference, alternate.preview, alternate.ownership)) : primary;
  // AgX compresses contrast. Use a modest midtone correction and verify the actual render.
  const exposure = round(clamp(1.15 * globalStops(fits), 1.25));
  const gains = new Map();
  for (const { name, stops, casts } of fits) {
    const remaining = .8 * (1.15 * stops - exposure);
    const rgb = casts.map(cast => round(2 ** clamp(remaining + clamp(.65 * cast, .28), 1)));
    if (rgb.some(g => Math.abs(g - 1) >= .01)) gains.set(name, rgb);
  }
  return { exposure, gains: Object.fromEntries(gains) };
}

// Backtrack once in exposure stops. Only local overshoot, never a change to
// geometry, camera or source identity, qualifies for a smaller step.
export function dampTones(settings, trial) {
  if (trial.accept || !trial.reasons.length || !trial.reasons.every(x =>
    x === "Local color regression" || x === "Local color regression in alternate view")) return null;
  const worst = Math.max(trial.worstRegression, trial.secondary?.worstRegression ?? 0);
  if (!Number.isFinite(worst) || worst <= 0) return null;
  const ratio = Math.min(.60, .035 / worst);
  const gains = Object.entries(settings.gains).map(([name, rgb]) => [name, rgb.map(x => round(x ** ratio))]);
  return { exposure: round(settings.exposure * ratio), gains: Object.fromEntries(gains) };
}

/** Score paired renders at the same quality, with all 64 regions in fixed spatial order. */
export async function assessTones(referenceBytes, baselineBytes, adjustedBytes) {
  const reference = await frame(referenceBytes);
  const contours = edges(reference);
  async function measure(bytes, tiles) {
    const candidate = await frame(bytes);
    const { colorError } = colors(reference, candidate, tiles);
    const sorted = tiles.slice().sort((a, b) => a - b);
    const p95 = round(sorted[Math.ceil(sorted.length * .95) - 1]);
    return { colorError, edgeError: edgeError(contours, edges(candidate)), p95 };
  }
  const from = [], to = [];
  const before = await measure(baselineBytes, from);
  const after = await measure(adjustedBytes, to);
  const worstRegression = round(Math.max(0, ...to.map((error, i) => error - from[i])));
  const reasons = [];
  const improvement = round(before.colorError - after.colorError);
  const strong = improvement > .025;
  if (improvement < Math.max(.003, .02 * before.colorError)) reasons.push("Insufficient color improvement");
  if (round(after.edgeError - before.edgeError) > (strong ? .008 : .003)) reasons.push("Higher edge error");
  if (worstRegression > (strong ? .06 : .04)) reasons.push("Local color regression");
  return { accept: !reasons.length, reasons, before, after, worstRegression };
}
