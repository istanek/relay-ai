import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { tempWorkspace } from "./helpers.mjs";
import { resolveInside } from "../lib/tools/workspace.ts";
import { sceneWorkflow, relayActions } from "../lib/integrations/sceneWorkflow.ts";
import { readReference, referenceFile } from "../lib/integrations/sceneReference.ts";
import { sceneChecks } from "../lib/review/verification.ts";

const tool = "relay.blender.measure";
const catalog = [{ name: "execute_blender_code", inputSchema: { type: "object", properties: { code: {}, user_prompt: {} } } }];
const contract = { objective: "Blender model z výkresu", requirements: [], runId: "run" };
const values = [[6090], [1530, 1100, 870, 1100, 1490]];
const shifted = [[6090], [1730, 1100, 670, 1100, 1490]];
function fixture(t) {
  const tmp = tempWorkspace();
  t.after(() => tmp.cleanup());
  const local = file => resolveInside(file, tmp.path);
  const plan = {
    source: "drawing.png", sha256: createHash("sha256").update("drawing bytes").digest("hex"),
    chains: [
      { id: "inside", segmentsMm: [2440, 210, 3440], totalMm: 6090, toleranceMm: 5,
        probe: { kind: "inside", objects: ["left", "right"], direction: [1, 0, 0], originM: [3, 0, .3] } },
      { id: "windows", segmentsMm: values[1], totalMm: 6090, toleranceMm: 5,
        probe: { kind: "openings", objects: ["a", "b", "c"], startM: [0, -.5, 1.2], endM: [6.09, -.5, 1.2],
          direction: [0, 1, 0], depthM: 1 } },
    ],
  };
  const save = () => writeFileSync(local(referenceFile), JSON.stringify(plan));
  save();
  writeFileSync(local(plan.source), "drawing bytes");
  writeFileSync(local("model.blend"), "saved scene");
  const run = async (args, invoke) => (await sceneWorkflow(tool, JSON.stringify(args), catalog, invoke, undefined, undefined, local)).output;
  const lock = () => run({ reference: true, lock: true }, () => assert.fail("lock dispatched to Blender"));
  const measure = (raw = values, extra = {}) => run({ reference: true }, async (_, args) => {
    assert.match(args.code, /evaluated_get/);
    assert.doesNotMatch(args.code, /1530|2440|drawing bytes|sha256/);
    const text = "RELAY_REFERENCE " + JSON.stringify({ file: "model.blend", dirty: false, values: raw, ...extra });
    return { pictures: [], output: { content: [{ type: "text", text }] } };
  });
  const verify = async (...receipts) => {
    const rows = receipts.flatMap((data, i) => [
      { run_id: "run", role: "assistant", tool_calls: JSON.stringify([{ id: String(i), function: {
        name: "mcp_call", arguments: JSON.stringify({ tool, server: "blender" }) } }]) },
      { run_id: "run", role: "tool", name: "mcp_call", state: "done", tool_call_id: String(i), content: JSON.stringify(data) },
    ]);
    return (await sceneChecks(rows, contract, "run", tmp.path))[0].passed;
  };
  return { plan, save, local, run, lock, measure, verify };
}

test("reference chains are checked before editor dispatch, including missing spans and excessive sampling", async t => {
  const { local, plan, save, lock, run } = fixture(t);
  assert.ok(relayActions(catalog).some(a => a.name === tool && a.description.includes("reference:true")));
  const original = readReference(local);
  plan.chains[0].segmentsMm = [2440, 3440];
  save();
  assert.match((await lock()).error, /missing partitions/);
  plan.chains[0] = original.chains[0];
  plan.chains[1].segmentsMm = [1, 1100, 870, 1100, 3019];
  plan.chains[1].toleranceMm = .1;
  plan.chains.push({ ...plan.chains[1], id: "extra" });
  save();
  assert.match((await lock()).error, /100,000/);
  plan.chains.pop();
  plan.chains[1] = original.chains[1];
  plan.chains[1].probe.direction = [1, 0, 0];
  save();
  assert.match((await lock()).error, /perpendicular/);
  assert.ok((await run({ reference: true, measurements: [] }, () => assert.fail())).error);
});

test("inner distance and every opening must match, even when total width is right", async t => {
  const { lock, measure, verify } = fixture(t);
  const pin = await lock();
  assert.match(pin.referenceLock, /^[a-f0-9]{64}$/);
  assert.equal(await verify(pin), false);
  const correct = await measure();
  assert.equal(await verify(pin, correct), true);
  const wrong = await measure(shifted);
  assert.deepEqual(wrong.geometry.checks[1].deltaMm, [200, 200, 0, 0, 0]);
  assert.equal(await verify(pin, wrong), false);
  assert.equal((await measure([[6060], values[1]])).geometry.matched, false);
  assert.equal((await measure([[], values[1]])).geometry.matched, false);
  assert.equal((await measure([[6090], [6090]])).geometry.matched, false);
  assert.equal((await measure([[6090], [1534, 1104, 866, 1096, 1490]])).geometry.matched, false);
  assert.ok((await measure(values, { dirty: true })).error);
  assert.match((await measure(values, { file: "../elsewhere.blend" })).error, /outside the workspace/);
});

test("the first host lock survives replacement, relocking, and downgrade to scene.json", async t => {
  const { local, plan, save, lock, measure, verify } = fixture(t);
  const pin = await lock();
  plan.chains[1].segmentsMm = shifted[1];
  save();
  const changed = await measure(shifted);
  assert.ok(changed.geometry.matched);
  assert.equal(await verify(pin, await lock(), changed), false);
  unlinkSync(local(referenceFile));
  const item = { object: "wall", axis: "x", metres: 6.09, tolerance: .01, confidence: "measured", source: "plan p.3" };
  writeFileSync(local("scene.json"), JSON.stringify({ measurements: [item] }));
  const legacy = { geometry: { file: "model.blend", checks: [item], matched: true } };
  assert.equal(await verify(legacy), true);
  assert.equal(await verify(pin, legacy), false);
});

test("source, workspace boundary and saved Blender file hashes remain live through verification", async t => {
  const { local, plan, save, lock, measure, verify } = fixture(t);
  const correct = await measure();
  assert.equal(await verify(correct), true);
  writeFileSync(local("model.blend"), "changed geometry");
  assert.equal(await verify(correct), false);
  const again = await measure();
  writeFileSync(local(plan.source), "changed source");
  assert.equal(await verify(again), false);
  assert.match((await lock()).error, /source hash mismatch/);
  plan.source = "../outside.pdf";
  save();
  assert.match((await lock()).error, /outside the workspace/);
});

test("Blender readback finds a displaced opening and accepts a repaired clean file", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, async t => {
  const { local, run, lock, verify } = fixture(t);
  const pin = await lock();
  const build = async shift => run({ reference: true }, async (_, args) => {
    const scene = local("trial.blend");
    const script = local("probe.py");
    writeFileSync(script, `import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
def wall(name, low, high):
    bpy.ops.mesh.primitive_cube_add(size=1, location=((high+low)/2,0,1.2))
    obj=bpy.context.object
    obj.name=name
    obj.scale=(high-low,.3,2.4)
wall("left",-.3,0)
wall("right",6.09,6.39)
wall("a",0,1.53+${shift})
wall("b",2.63+${shift},3.50)
wall("c",4.60,6.09)
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(scene)})
bpy.ops.wm.open_mainfile(filepath=${JSON.stringify(scene)},use_scripts=False,load_ui=False)
${args.code}`);
    const text = execFileSync(process.env.RELAY_TEST_BLENDER, ["--background", "--factory-startup", "--disable-autoexec",
      "--python-exit-code", "1", "--python", script], { encoding: "utf8", windowsHide: true, timeout: 60000 });
    return { pictures: [], output: { content: [{ type: "text", text }] } };
  });
  const bad = await build(.2);
  assert.equal(bad.error, undefined);
  assert.equal(await verify(pin, bad), false);
  assert.ok(Math.abs(bad.geometry.checks[1].deltaMm[0] - 200) < 1);
  const fixed = await build(0);
  assert.equal(fixed.error, undefined);
  assert.equal(await verify(pin, fixed), true);
});
