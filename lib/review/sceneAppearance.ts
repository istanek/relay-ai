import sharp from "sharp";

type Feature = { id: string; box: number[] };
type Regression = { id: string; reason: string };

async function inspect(bytes: Buffer) {
  // Match the viewer's bounds, and never let Sharp interpret a string as a path.
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 24 * 1024 ** 2) throw new Error("Invalid scene image buffer.");
  const image = sharp(bytes, { limitInputPixels: 40_000_000, animated: false, failOn: "warning" });
  const { width, height, format } = await image.metadata();
  if (!width || !height || !["png", "jpeg", "webp", "gif"].includes(format)) throw new Error("Expected a raster scene image.");
  return { image, width, height };
}

// A summed-area table gives a constant-time search for a nearby edge with the
// same orientation. The current view gets a lower threshold to tolerate relighting.
function edges(rgb: Buffer, width: number, height: number, threshold: number) {
  const size = width * height, direction = new Uint8Array(size);
  const x = new Uint32Array(size), y = new Uint32Array(size);
  const luma = new Uint8Array(size);
  for (let i = 0; i < size; i++) luma[i] = (rgb[i*3]*54 + rgb[i*3+1]*183 + rgb[i*3+2]*19) >> 8;
  for (let row = 1; row < height; row++) {
    let nX = 0, nY = 0;
    for (let col = 1; col < width; col++) {
      const i = row*width+col;
      if (row+1 < height && col+1 < width) {
        const dx = Math.abs(luma[i-1]-luma[i+1]), dy = Math.abs(luma[i-width]-luma[i+width]);
        if (Math.max(dx,dy) > threshold) {
          direction[i] = dx >= dy ? 1 : 2;
          if (dx >= dy) nX++;
          else nY++;
        }
      }
      x[i] = nX + x[i-width];
      y[i] = nY + y[i-width];
    }
  }
  return { rgb, direction, x, y };
}

type Frame = ReturnType<typeof edges>;

function nearby(frame: Frame, direction: number, x: number, y: number, width: number, height: number, radius: number) {
  const table = direction === 1 ? frame.x : frame.y;
  const left = Math.max(0,x-radius-1), right = Math.min(width-1,x+radius);
  const top = Math.max(0,y-radius-1)*width, bottom = Math.min(height-1,y+radius)*width;
  return table[bottom+right]-table[bottom+left]-table[top+right]+table[top+left] > 0;
}

// A material hue reversal must affect a majority of the region. Dark, neutral
// or snow-covered surfaces and changes of saturation alone supply no such vote.
function changedHue(ref: Buffer, prev: Buffer, now: Buffer, i: number) {
  const r = ref[i], g = ref[i+1], b = ref[i+2];
  const sum = r+g+b, previous = prev[i]+prev[i+1]+prev[i+2], current = now[i]+now[i+1]+now[i+2];
  if (Math.min(sum,previous,current) < 80) return false;
  const u = (r-g)/sum, v = (b-g)/sum;
  const a = (now[i]-now[i+1])/current, b2 = (now[i+2]-now[i+1])/current;
  if (u*u+v*v < .014 || a*a+b2*b2 < .014 || (u-a)**2+(v-b2)**2 < .055) return false;
  if (u*a+v*b2 > .45*Math.sqrt((u*u+v*v)*(a*a+b2*b2))) return false;
  const du = (prev[i]-prev[i+1])/previous-u, dv = (prev[i+2]-prev[i+1])/previous-v;
  return du*du+dv*dv < .012;
}

/** Additional negative evidence for a previously accepted view. A clean result
 * alone never demonstrates fidelity. Coordinates are normalized LTRB, top left. */
export async function compareAppearance(reference: Buffer, current: Buffer, previous: Buffer,
  features: Feature[]): Promise<Regression[]> {
  if (features.length > 48) throw new Error("Expected up to 48 scene features.");
  if (!features.length) return [];
  const inputs = await Promise.all([reference, previous, current].map(inspect));
  const width = Math.min(768, ...inputs.map(i => i.width)), height = Math.min(768, ...inputs.map(i => i.height));
  if (Math.min(width,height) < 10) return [];
  const frames: Frame[] = [];
  for (const { image } of inputs) {
    const rgb = await image.resize(width,height,{fit:"fill"}).flatten().toColourspace("srgb")
      .blur(.8).raw().toBuffer();
    frames.push(edges(rgb, width, height, [22,18,10][frames.length]));
  }
  const [ref, prev, now] = frames;
  const issues: Regression[] = [];
  for (const { id, box } of features) {
    if (box.length !== 4 || !box.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) continue;
    const [left, top, right, bottom] = box.map((v,i) => Math.round(v*(i%2 ? height : width)));
    const w = right-left, h = bottom-top;
    if (Math.min(w,h) < 10 || w*h < 196) continue;
    const radius = Math.max(2,Math.min(8,Math.round(Math.min(w,h)*.05)));
    let anchors = 0, accepted = 0, retained = 0, hue = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = y*width+x;
        if (changedHue(ref.rgb, prev.rgb, now.rgb, i*3)) hue++;
        const d = ref.direction[i];
        if (!d) continue;
        anchors++;
        if (!nearby(prev,d,x,y,width,height,radius)) continue;
        accepted++;
        if (nearby(now,d,x,y,width,height,radius)) retained++;
      }
    }
    if (accepted >= Math.max(16, .005*w*h, anchors*.55) && retained < accepted*.36) {
      issues.push({ id, reason: "Most previously matched edges are missing or displaced relative to the reference." });
    } else if (hue > .53*w*h) {
      issues.push({ id, reason: "The dominant color changed substantially from both the reference and the accepted view." });
    }
  }
  return issues;
}
