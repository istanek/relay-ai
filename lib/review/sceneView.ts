import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { z } from "zod";

type ResolveInside = (path: string, root: string) => string;
const point = z.tuple([z.number(), z.number(), z.number()]);
const name = z.string().trim().min(1).max(128);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const view = z.object({
  version: z.literal(1), sceneId: name, revision: digest,
  renderSha256: digest.optional(), referenceSha256: digest.optional(),
  camera: z.object({ id: name, location: point, target: point, fov: z.number().positive().lt(180),
    width: z.number().int().positive(), height: z.number().int().positive() }),
  blend: z.string().max(255).regex(/^[^/\\:]+\.blend$/i), sha256: digest, manifestSha256: digest.optional(),
});

async function checkHash(path: string, expected: string, signal?: AbortSignal) {
  const saved = await stat(path);
  if (!saved.isFile() || !saved.size) throw new Error("Missing scene data for this view.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  if (hash.digest("hex") !== expected) throw new Error("Scene changed. Export the camera receipt and render again.");
}

/** Bind a matched view to a small export receipt and to the actual saved Blender file.
 * The receipt is provenance for a render, not an independent proof of camera placement. */
export async function bindSceneView(root: string, file: string, reference: string, render: string,
  signal: AbortSignal | undefined, resolveInside: ResolveInside) {
  signal?.throwIfAborted();
  const path = resolveInside(file, root);
  const info = await stat(path);
  if (!info.isFile() || info.size > 64 * 1024) throw new Error("Expected a small scene view JSON file.");
  const bytes = await readFile(path, { signal });
  const data = view.parse(JSON.parse(bytes.toString("utf8")));
  if ((data.renderSha256 && data.renderSha256 !== render) || (data.referenceSha256 && data.referenceSha256 !== reference)) {
    throw new Error("Camera receipt belongs to a different photo or render. Check the camera and revision.");
  }
  await checkHash(resolveInside(join(dirname(path), data.blend), root), data.sha256, signal);
  if (data.manifestSha256) await checkHash(resolveInside(join(dirname(path), "scene.json"), root), data.manifestSha256, signal);
  return { path: relative(root, path), sha256: createHash("sha256").update(bytes).digest("hex"),
    sceneId: data.sceneId, revision: data.revision, camera: data.camera, blendSha256: data.sha256,
    manifestSha256: data.manifestSha256, referenceSha256: reference, renderSha256: render };
}

export type SceneView = Awaited<ReturnType<typeof bindSceneView>>;

export async function currentSceneView(root: string, held: SceneView, reference: string, render: string,
  signal: AbortSignal | undefined, resolveInside: ResolveInside) {
  try {
    const now = await bindSceneView(root, held.path, reference, render, signal, resolveInside);
    return now.sha256 === held.sha256 && now.sceneId === held.sceneId && now.revision === held.revision
      && now.blendSha256 === held.blendSha256 && now.manifestSha256 === held.manifestSha256 && now.referenceSha256 === held.referenceSha256
      && now.renderSha256 === held.renderSha256 && JSON.stringify(now.camera) === JSON.stringify(held.camera);
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}
