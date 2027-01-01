// Next's standalone output is the server and its traced node_modules, and
// nothing else: it expects .next/static and public to be copied in beside it.
// Without this the window comes up unstyled.

import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reportBuild } from "./check-built-references.mjs";
import { cleanStandalone } from "./standalone-cleanup.mjs";
import { bundlePhoto } from "./bundle-photo.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = process.env.SPARK_BUILD_DIR || ".next";
const standalone = join(root, buildDir, "standalone");

if (!existsSync(standalone)) {
  console.error("No standalone output. Run `next build` first.");
  process.exit(1);
}
if (!existsSync(join(standalone, "server.js"))) {
  throw new Error("Standalone server.js is missing. Check the build's tracing root before bundling.");
}

console.log(`removed ${cleanStandalone(root, buildDir)} non-runtime entries from standalone output`);

// The Windows standalone trace can contain Sharp's native addon without its adjacent libvips DLLs.
// Use the exact platform package installed from the lockfile. Cross-target release staging replaces it later.
if (process.platform === "win32") {
  const relative = join("node_modules", "@img", "sharp-win32-" + process.arch, "lib");
  const libraries = readdirSync(join(root, relative)).filter(name => /^libvips[\w.+-]*\.dll$/i.test(name));
  if (!libraries.length) throw new Error("Missing Sharp runtime libraries in " + relative);
  for (const name of libraries) cpSync(join(root, relative, name), join(standalone, relative, name));
  console.log("copied Windows libvips libraries");
  // Skia loads its Unicode tables beside the addon. A build without this file
  // can terminate Node on the first PDF containing a text layer.
  const icu = join("node_modules", "@napi-rs", "canvas-win32-" + process.arch + "-msvc", "icudtl.dat");
  cpSync(join(root, icu), join(standalone, icu));
}

mkdirSync(join(standalone, buildDir), { recursive: true });
cpSync(join(root, buildDir, "static"), join(standalone, buildDir, "static"), { recursive: true });
console.log("copied static assets");

// Keep the command helpers outside public. read_skill exposes only the bundled allowlist.
const sceneHelpers = {
  "relay-blender": ["quick_primitives.py", "scene_kit.py", "dining_set.py", "scene_transfer.py",
    "PHOTO.md", "photo.mjs", "photo_workflow.mjs", "photo_build.py", "photo_space.py", "photo_shapes.py", "photo_context.py",
    "photo_fit.py", "photo_evidence.mjs", "photo_inputs.mjs", "photo_room.py", "photo_furniture.py", "photo_decor.py", "photo_room_audit.py", "photo_spacing.py",
    "photo_measure.py", "photo_vision.py", "photo_stereo.py", "photo_segments.py", "photo_depth.py",
    "photo_depth_pose.py", "photo_room_fit.py", "photo_object_fit.py", "photo_occlusion.py",
    "photo_preflight.py",
    "photo_exterior.py", "photo_glazing.py", "photo_envelope.py", "photo_outdoors.py",
    "STUDIO.md", "architecture.py", "furniture.py", "materials.py", "placement.py", "vision.py", "site_3d.py",
    "studio.cjs", "director.py", "seating.py", "styling.py", "studio-example.json", "projection.py", "cycles_preview.py"],
  "relay-unreal": ["scene_sync.py", "scene_check.cjs"],
  "relay-realityscan": ["SKILL.md", "align.cjs", "mesh.cjs", "fragment.py", "landmarks.cjs"],
};
for (const [skill, files] of Object.entries(sceneHelpers)) {
  for (const name of files) {
    const relative = join("skills", skill, name);
    cpSync(join(root, relative), join(standalone, relative));
  }
}

await bundlePhoto(root, standalone);
// PDF.js resolves this worker relative to its entry file at runtime, outside the Next trace.
const pdfWorker = join("node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.mjs");
cpSync(join(root, pdfWorker), join(standalone, pdfWorker));

if (existsSync(join(root, "public"))) {
  cpSync(join(root, "public"), join(standalone, "public"), { recursive: true });
  console.log("copied public");
}

// Last, the finished build is read for a name that nothing binds: an import the build lost while the source was right,
// which 2.9.0 and 3.0.0 shipped (scripts/check-built-references.mjs). A build that has one fails here, so a release
// gets no stamp from it and a preview is not handed over with it.
if (reportBuild(join(root, buildDir)) !== 0) process.exit(1);
