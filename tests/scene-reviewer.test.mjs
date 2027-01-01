import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { resolveInside } from "../lib/tools/workspace.ts";
import { gradeScene, gamePresentation } from "../lib/review/sceneCritique.ts";
import { extractScene, extractionPrompt } from "../lib/review/sceneExtraction.ts";
import { sceneReviewer } from "../lib/review/sceneReviewer.ts";
import { bindSceneView, currentSceneView } from "../lib/review/sceneView.ts";
import { sceneChecks } from "../lib/review/verification.ts";

const hash = data => createHash("sha256").update(data).digest("hex");
const prefs = { RELAY_SCENE_REVIEW_CONNECTION: "second", RELAY_SCENE_REVIEW_MODEL: "critic" };
const verdict = flags => JSON.stringify({
  reference: "interior", view: "interior", sameSubject: true, framed: true, detailed: true, editorUi: false,
  fix: "Keep both windows.", ...flags
});
const defect = { object: "window", critical: true, region: [0.2,0.3,0.6,0.8], fix: "Move this window left." };

const proposal = { objects: [{ kind:"chair", box:[.1,.2,.4,.5], material:"wood", color:"#aa5533",
  floor:[.25,.49], confidence:.9, id:"forged", command:"never execute" }], dimensions:[] };
test("scene proposals retain source hashes, discard instructions and keep photographed sizes untrusted", () => {
  const dimension = { start:[.1,.5], end:[.4,.5], mm:1200, confidence:.86 };
  const parse = (data, mode="interior") => extractScene(mode, JSON.stringify(data), {width:450,height:300,sha256:hash("img")});
  const features = parse(proposal);
  assert.equal(features.status,"unverified");
  assert.equal(features.objects[0].id,"chair-1");
  assert.equal(features.sha256,hash("img"));
  assert.ok(!("command" in features.objects[0]));
  const scaled = { ...proposal, dimensions:[dimension] };
  assert.throws(()=>parse(scaled), /photograph/);
  assert.deepEqual(parse(scaled,"plan").dimensions, [dimension]);
  for (const bad of [{box:[.5,.4,.4,.8]}, {kind:"script"}, {color:"url()"}, {floor:[2,1]}, {confidence:-1}]) {
    assert.throws(()=>parse({ ...proposal, objects:[{...proposal.objects[0],...bad}] }));
  }
});

test("the scene reviewer accepts only a host-selected connection and an exact private address for LAN", () => {
  const second = { id: "second", type: "openai", baseUrl: "http://127.0.0.1:8123/v1" };
  assert.equal(sceneReviewer([second], {}), undefined);
  assert.equal(sceneReviewer([second], prefs).model, "critic");
  assert.throws(() => sceneReviewer([second], { ...prefs, RELAY_SCENE_REVIEW_MODEL: "" }));
  assert.throws(() => sceneReviewer([second], { ...prefs, RELAY_SCENE_REVIEW_MODEL: "qwen:cloud" }));
  assert.throws(() => sceneReviewer([{ ...second, extraUrls: ["https://example.test/"] }], prefs));
  const lan = { ...second, baseUrl: "http://192.168.3.8:8123/v1" };
  assert.throws(() => sceneReviewer([lan], prefs));
  const pin = { ...prefs, RELAY_SCENE_REVIEW_URL: lan.baseUrl };
  assert.equal(sceneReviewer([lan], pin).endpoint, lan);
  assert.throws(() => sceneReviewer([{ ...lan, baseUrl: lan.baseUrl + "2" }], pin));
  for (const baseUrl of ["https://example.test/v1", "http://10.2.3.4.example.test/v1", "https://x@127.0.0.1/v1"]) {
    assert.throws(() => sceneReviewer([{ ...second, baseUrl }], { ...prefs, RELAY_SCENE_REVIEW_URL: baseUrl }));
  }
});

test("localized critical defects block image acceptance even when other flags are true", () => {
  const answer = verdict({ defects: [defect] });
  assert.equal(gradeScene(answer, true).passed, false);
  assert.equal(gamePresentation(gradeScene(answer, false)), false);
  assert.deepEqual(gradeScene(answer, true).defects, [defect]);
  for (const region of [[0.4,0,0.1,1],[0,0,1.1,1],[0,0,0,0],[0,0,1]]) {
    assert.throws(() => gradeScene(verdict({ defects: [{ ...defect, region }] }), true));
  }
});

function fixture(t) {
  const tmp = tempWorkspace();
  t.after(() => tmp.cleanup());
  const write = (name, data) => writeFileSync(join(tmp.path, name), data);
  const data = { version: 1, sceneId: "Dining", revision: hash("rev1"), sha256: hash("blend"), blend: "scene.blend",
    manifestSha256: hash("manifest"), camera: { id: "front", location: [0,1,2], target: [0,0,2], fov: 66, width: 300, height: 200 } };
  write("view.json", JSON.stringify(data));
  write("scene.blend", "blend");
  write("scene.json", "manifest");
  return { root: tmp.path, write, data };
}

test("a named view binds its original camera, scene bytes, manifest, and both images to a receipt", async t => {
  const { root, write, data } = fixture(t);
  const bind = () => bindSceneView(root, "view.json", "a", "b", undefined, resolveInside);
  const held = await bind();
  const current = (ref = "a", render = "b") => currentSceneView(root, held, ref, render, undefined, resolveInside);
  assert.equal(await current(), true);
  assert.equal(await current("c"), false);
  assert.equal(await current("a", "d"), false);
  write("scene.blend", "new");
  assert.equal(await current(), false);
  write("scene.blend", "blend");
  write("scene.json", "updated");
  assert.equal(await current(), false);
  write("scene.json", "manifest");
  write("view.json", JSON.stringify({ ...data, camera: { ...data.camera, fov: 67 } }));
  assert.equal(await current(), false);
  write("view.json", JSON.stringify({ ...data, blend: "../other.blend" }));
  await assert.rejects(bind);
  await assert.rejects(() => currentSceneView(root, held, "a", "b", AbortSignal.abort(), resolveInside), /aborted/i);
});

test("a configured critic keeps paired pixels away from both text and vision planners, including on failure", async t => {
  const old = { ...process.env }, { root, write } = fixture(t);
  for (const color of ["red", "blue"]) {
    write(color + ".png", await sharp({ create: { width: 300, height: 200, channels: 3, background: color } }).png().toBuffer());
  }
  const endpoint = (id, vision) => fakeProvider((body, response, _i, request) => {
    if (body.messages) return reply(response, { content: JSON.stringify(body).includes(extractionPrompt.slice(0,35))
      ? JSON.stringify(proposal) : verdict({ defects: [] }) });
    response.end(JSON.stringify(request.url === "/props" ? { model_alias: id, modalities: { vision } } : { data: [{ id }] }));
  }, { metadata: true });
  const speaker = await endpoint("writer", false), reviewer = await endpoint("critic", true), vision = await endpoint("writer-vision", true);
  useProvider(speaker.url, { ...prefs, RELAY_SCENE_REVIEW_URL: "", AGENT_WORKSPACE: root, SPARK_TASK_MAX_ROUNDS: "15",
    LLM_ENDPOINTS: "test,second,vision", LLM_SECOND_URL: reviewer.url, LLM_SECOND_TYPE: "openai",
    LLM_VISION_URL: vision.url, LLM_VISION_TYPE: "openai" });
  const conversation = createConversation("View proof"), entry = beginRun(conversation.id, root, "test", "writer");
  t.after(async () => {
    finishRun(entry.run.id, "completed");
    entry.dispose();
    await Promise.all([speaker.close(), reviewer.close(), vision.close()]);
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
  });
  const ctx = { conversationId: conversation.id, runId: entry.run.id, workspace: root, endpoint: "test", model: "writer" };
  const prompt = "Photorealistic Blender interior render based on photos. Private history.";
  addMessage(conversation.id, "user", prompt, { runId: ctx.runId });
  const args = { path: "red.png", compare_with: "blue.png", scene_view: "view.json" };
  const execute = (params, who = ctx) => withTaskUsageContext(ctx.runId, () => executeTool("view_image", params, who));
  const result = await execute(args);
  assert.equal(result.result.critique.passed, true);
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.result.critique.reviewer, { connection: "second", model: "critic" });
  assert.equal(result.result.critique.sceneView.camera.id, "front");
  const calls = () => reviewer.requests.filter(body => body.messages);
  assert.equal(calls().length, 1);
  assert.equal(calls()[0].model, "critic");
  assert.ok(!calls()[0].tools?.length);
  assert.equal(calls()[0].messages.at(-1).content.filter(p => p.type === "image_url").length, 2);
  assert.doesNotMatch(JSON.stringify(calls()), /Private history|view\.json|scene\.blend|red\.png/);
  assert.equal(db().prepare("SELECT count(*) n FROM task_usage WHERE purpose='scene_visual_review' AND run_id=?").get(ctx.runId).n, 1);
  const comparison = data => ({ role: "tool", run_id: ctx.runId, name: "view_image", state: "done", content: JSON.stringify(data) });
  const earlier = structuredClone(result.result);
  delete earlier.critique.sceneView;
  const rows = [{ role: "user", run_id: ctx.runId, content: prompt }, comparison(earlier), comparison(result.result)];
  const checks = async () => Object.fromEntries((await sceneChecks(rows, null, ctx.runId, root)).map(row => [row.checkId, row.passed]));
  assert.deepEqual(await checks(), { "scene-fidelity": true, "scene-reference": true });
  const visual = { ...ctx, endpoint: "vision", model: "writer-vision" };
  assert.equal((await execute({ path: "red.png" }, visual)).images.length, 1);
  const reviewed = await execute(args, visual);
  assert.equal(reviewed.result.critique.passed, true);
  assert.deepEqual(reviewed.images, []);
  const extracted = await execute({path:"red.png",scene_extract:"interior"});
  assert.deepEqual(extracted.images, []);
  assert.equal(extracted.result.features.objects[0].id, "chair-1");
  assert.equal(extracted.result.features.width,300);
  assert.deepEqual(extracted.result.reviewer,{connection:"second",model:"critic"});
  assert.equal(calls()[2].messages.at(-1).content.filter(p=>p.type==="image_url").length,1);
  assert.ok(!calls()[2].tools?.length);
  assert.doesNotMatch(JSON.stringify(calls()[2]), /Private history|red\.png/);
  await assert.rejects(() => execute({...args,scene_extract:"plan"}));
  process.env.RELAY_SCENE_REVIEW_MODEL = "gone";
  const unavailable = await execute(args, visual);
  assert.equal(unavailable.result.critique.passed, false);
  assert.deepEqual(unavailable.images, []);
  assert.deepEqual(unavailable.result.critique.sceneView, result.result.critique.sceneView);
  assert.equal(calls().length, 3);
  assert.ok(!speaker.requests.some(body => body.messages));
  assert.ok(!vision.requests.some(body => body.messages));
  // The earlier unbound review of this render cannot stand in for a now-stale camera review.
  write("scene.json", "new manifest");
  assert.deepEqual(await checks(), { "scene-fidelity": false, "scene-reference": false });
  write("scene.json", "manifest");
  write("scene.blend", "new revision");
  assert.deepEqual(await checks(), { "scene-fidelity": false, "scene-reference": false });
  await assert.rejects(() => execute({ path: "red.png" }), /does not support images/);
});
