import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempWorkspace } from "./helpers.mjs";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";

const script = String.raw`import sys
from pathlib import Path
from types import SimpleNamespace as NS
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
import cycles_preview as preview

# Exercise a real Cycles scene without enumerating the host GPUs or invoking the renderer.
scene = preview.bpy.context.scene
scene.render.engine = "CYCLES"

def setup(types, outcomes=(), unsupported=()):
    devices = [NS(type=t, name=f"{t}-{i}", use=True) for i, t in enumerate(types)]
    prefs = NS(devices=devices)
    attempts = []

    def refresh():
        if prefs.compute_device_type in unsupported:
            raise TypeError("Unsupported compute backend")

    def render(*, write_still):
        assert write_still
        backend = "CPU" if scene.cycles.device == "CPU" else prefs.compute_device_type
        if backend != "CPU":
            active = [d for d in devices if d.use]
            assert active and all(d.type == backend for d in active)
        attempts.append(backend)
        assert len(attempts) <= len(outcomes), attempts
        outcome = outcomes[len(attempts)-1]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    prefs.refresh_devices = refresh
    addons = {"cycles": NS(preferences=prefs)}
    preview.bpy = NS(context=NS(preferences=NS(addons=addons)), ops=NS(render=NS(render=render)))
    return devices, attempts

scene.cycles.device = "GPU"
setup(["CPU"])
assert preview.select_device(scene) == ("CPU", [])
assert scene.cycles.device == "CPU"
preview.bpy.context.preferences.addons.clear()
assert preview.select_device(scene) == ("CPU", [])

hardware = ["CPU", "CUDA", "OPTIX", "CUDA", "OPTIX"]
devices, _ = setup(hardware)
assert preview.select_device(scene) == ("OPTIX", ["OPTIX-2", "OPTIX-4"])
assert scene.cycles.device == "GPU"
assert [d.use for d in devices] == [False,False,True,False,True]
assert preview.select_device(scene, {"OPTIX"}) == ("CUDA", ["CUDA-1", "CUDA-3"])
assert [d.use for d in devices] == [False,True,False,True,False]
setup(hardware, unsupported={"OPTIX"})
assert preview.select_device(scene)[0] == "CUDA"
for backend in ("METAL", "HIP", "ONEAPI"):
    setup(["CPU", backend])
    assert preview.select_device(scene) == (backend, [backend+"-1"])

# A successful fallback is carried forward by the caller to the next view.
done = {"FINISHED"}
_, attempts = setup(hardware, [RuntimeError("OptiX initialization failed"), done, done])
selected = preview.render_still(scene, preview.select_device(scene))
assert selected == ("CUDA", ["CUDA-1", "CUDA-3"])
assert preview.render_still(scene, selected) == selected
assert attempts == ["OPTIX", "CUDA", "CUDA"]

oom = RuntimeError("Out of memory")
_, attempts = setup(hardware, [oom, RuntimeError("CUDA error"), done])
assert preview.render_still(scene, preview.select_device(scene)) == ("CPU", [])
assert attempts == ["OPTIX", "CUDA", "CPU"]
assert scene.cycles.device == "CPU"

for types, outcome, expected in [
    (hardware, RuntimeError("Cannot write output file"), ["OPTIX"]),
    (hardware, RuntimeError("No space left on device writing gpu.png"), ["OPTIX"]),
    (hardware, {"CANCELLED"}, ["OPTIX"]),
    (["CPU"], oom, ["CPU"]),
]:
    _, attempts = setup(types, [outcome])
    try:
        preview.render_still(scene, preview.select_device(scene))
    except RuntimeError as err:
        if isinstance(outcome, Exception):
            assert err is outcome
        else:
            assert "cancel" in str(err).lower()
    else:
        raise AssertionError("Render failure went unreported")
    assert attempts == expected

print("RELAY_DEVICE_TEST_OK")
`;

test("Cycles selects one backend and retries only failed GPU renders", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  const file = "cycles_preview.py";
  writeFileSync(join(temp.path, file), sceneSkill("relay-blender", file).content);
  const input = join(temp.path, "devices.py");
  writeFileSync(input, script);
  const output = execFileSync(process.env.RELAY_TEST_BLENDER,
    ["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", input],
    { encoding: "utf8", windowsHide: true, timeout: 90000 });
  assert.match(output, /RELAY_DEVICE_TEST_OK/);
  const receipts = output.split(/\r?\n/)
    .filter(line => line.startsWith("RELAY_RENDER_DEVICE "))
    .map(line => JSON.parse(line.slice("RELAY_RENDER_DEVICE ".length)));
  const cuda = { backend: "CUDA", devices: ["CUDA-1", "CUDA-3"] };
  assert.deepEqual(receipts, [cuda, cuda, { backend: "CPU", devices: [] }]);
});
