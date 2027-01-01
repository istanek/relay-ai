import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";
import { privateReleasePath } from "../scripts/release-audit.mjs";
import { BUILD_INPUTS } from "../scripts/release-stamp.mjs";

// Inspect the two manifests without running a production build or installer.
function manifest(script) {
  const source = readFileSync(new URL("../scripts/" + script, import.meta.url), "utf8");
  const literal = source.match(/const sceneHelpers = (\{[\s\S]*?\n\});/);
  assert.ok(literal, script + " must explicitly allowlist scene files");
  return JSON.parse(literal[1].replace(/,\s*}/, "}"));
}

test("the installer stages every bundled scene helper and the generated Blender runtime", () => {
  const bundled = manifest("bundle.mjs"), installed = manifest("release.mjs");
  assert.deepEqual(Object.keys(bundled).sort(), ["relay-blender", "relay-realityscan", "relay-unreal"]);
  for (const [skill, names] of Object.entries(bundled)) {
    for (const file of names) {
      assert.match(file, /^[a-zA-Z0-9_-]+\.(?:py|cjs|mjs|json|md)$/);
      assert.ok(sceneSkill(skill, file).content.length, skill + "/" + file);
      const path = "skills/" + skill + "/" + file;
      assert.match(path, BUILD_INPUTS);
      assert.equal(privateReleasePath(".next/standalone/" + path), false);
      assert.equal(privateReleasePath(path), true);
    }
  }
  const runtime = "photo-runtime.cjs";
  assert.ok(!bundled["relay-blender"].includes(runtime));
  assert.throws(() => sceneSkill("relay-blender", runtime));
  bundled["relay-blender"].push(runtime);
  assert.deepEqual(Object.keys(installed).sort(), Object.keys(bundled).sort());
  for (const [skill, names] of Object.entries(bundled)) {
    assert.deepEqual(installed[skill].sort(), names.sort(), skill);
  }
});
