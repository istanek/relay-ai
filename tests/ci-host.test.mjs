import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { hostIssues, peArchitecture } from "../scripts/check-ci-host.mjs";

const nativeArm = { nodeVersion: "v22.13.0", platform: "win32", nodeArch: "arm64", hardwareArch: "arm64", nodeBinaryArch: "arm64", runnerExecutableArch: "windows/arm64", git: "git version 2", powershell: "5.1" };

test("Linux native host accepts ARM64 and x64 while rejecting an emulated runner", () => {
  const linux = { ...nativeArm, platform: "linux", nodeBinaryArch: null, powershell: null, runnerExecutableArch: "linux/arm64" };
  assert.deepEqual(hostIssues(linux, { platform: "linux", arch: "arm64" }), []);
  assert.match(hostIssues({ ...linux, runnerExecutableArch: "linux/amd64" }, { platform: "linux", arch: "arm64" }).join(" "), /Runner executable/);
  assert.match(hostIssues({ ...linux, nodeArch: "x64" }, { platform: "linux", arch: "arm64" }).join(" "), /native arm64/);
  assert.deepEqual(hostIssues({ ...linux, nodeArch: "x64", hardwareArch: "x64", runnerExecutableArch: "linux/amd64" }, { platform: "linux", arch: "x64" }), []);
});

test("CI host rejects emulated Node, runner and hardware rather than mislabelling a cross-build", () => {
  assert.deepEqual(hostIssues(nativeArm), []);
  assert.match(hostIssues({ ...nativeArm, nodeArch: "x64", nodeBinaryArch: "x64" }).join(" "), /native arm64 Node/);
  assert.match(hostIssues({ ...nativeArm, runnerExecutableArch: "windows/amd64" }).join(" "), /Runner executable/);
  assert.match(hostIssues({ ...nativeArm, hardwareArch: "unknown" }).join(" "), /hardware/);
  assert.match(hostIssues({ ...nativeArm, nodeArch: "x64", nodeBinaryArch: "x64", runnerExecutableArch: "windows/amd64" }, { platform: "win32", arch: "x64" }).join(" "), /emulated/);
  assert.deepEqual(hostIssues({ ...nativeArm, hardwareArch: "x64", nodeArch: "x64", nodeBinaryArch: "x64", runnerExecutableArch: "windows/amd64" }, { platform: "win32", arch: "x64" }), []);
});

test("CI host requires the SQLite-capable Node floor and tools available to the account", () => {
  assert.match(hostIssues({ ...nativeArm, nodeVersion: "v22.12.0" }).join(" "), /22.13/);
  assert.match(hostIssues({ ...nativeArm, nodeVersion: "v20.20.0" }).join(" "), /22.13/);
  assert.deepEqual(hostIssues({ ...nativeArm, nodeVersion: "v24.1.0" }), []);
  assert.match(hostIssues({ ...nativeArm, git: null, powershell: null }).join(" "), /Git.*PowerShell/);
  assert.match(hostIssues({ ...nativeArm, platform: "linux" }).join(" "), /Expected win32/);
});

test("CI executable header distinguishes ARM64, AMD64 and corrupt PE files", () => {
  const bytes = Buffer.alloc(128);
  assert.equal(peArchitecture(bytes), "unknown");
  bytes.write("MZ"); bytes.writeUInt32LE(64, 0x3c); bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0xaa64, 68); assert.equal(peArchitecture(bytes), "arm64");
  bytes.writeUInt16LE(0x8664, 68); assert.equal(peArchitecture(bytes), "x64");
  bytes.writeUInt32LE(0xffffffff, 0x3c); assert.equal(peArchitecture(bytes), "unknown");
  assert.equal(peArchitecture(Buffer.alloc(1)), "unknown");
});

const pipeline = parse(readFileSync(new URL("../.gitlab-ci.yml", import.meta.url), "utf8"));
// Evaluate the limited comparison/AND grammar actually used in workflow rules.
// Unknown syntax fails the test; no JS evaluation or copy of the selection logic.
function selected(env) {
  for (const rule of pipeline.workflow.rules) {
    const matches = !rule.if || rule.if.split(" && ").every(term => {
      const part = /^\$([A-Z_]+)(?: == "([^"]+)")?$/.exec(term);
      assert.ok(part, `Unsupported workflow condition: ${term}`);
      return part[2] === undefined ? Boolean(env[part[1]]) : env[part[1]] === part[2];
    });
    if (matches) return rule.when !== "never";
  }
  return false;
}

test("CI workflow selects release tags and MRs, suppressing only duplicate branch pushes", () => {
  assert.equal(selected({ CI_PIPELINE_SOURCE: "push", CI_COMMIT_BRANCH: "main" }), true);
  assert.equal(selected({ CI_PIPELINE_SOURCE: "push", CI_COMMIT_BRANCH: "feature", CI_OPEN_MERGE_REQUESTS: "1" }), false);
  assert.equal(selected({ CI_PIPELINE_SOURCE: "merge_request_event", CI_OPEN_MERGE_REQUESTS: "1" }), true);
  assert.equal(selected({ CI_PIPELINE_SOURCE: "push", CI_COMMIT_TAG: "v1.6.0" }), true);
  assert.equal(selected({ CI_PIPELINE_SOURCE: "web", CI_COMMIT_BRANCH: "feature", CI_OPEN_MERGE_REQUESTS: "1" }), true);
  assert.equal(selected({ CI_PIPELINE_SOURCE: "trigger", CI_COMMIT_BRANCH: "feature", CI_OPEN_MERGE_REQUESTS: "1" }), true);
  assert.equal(selected({ CI_PIPELINE_SOURCE: "unknown" }), false);
});

test("CI packaging cannot bypass verification and does not require a second Windows runner", () => {
  assert.equal(pipeline.variables.WINDOWS_RUNNER_TAG, "windows-arm64");
  assert.equal(pipeline.variables.WINDOWS_RUNNER_ARCH, "arm64");
  for (const name of ["windows-preview", "macos-preview"]) {
    const job = pipeline[name];
    assert.deepEqual(job.needs, name === "macos-preview" ? [] : [{ job: "verify", artifacts: false }]);
    assert.deepEqual(job.rules, [{ when: "manual", allow_failure: true }]);
    assert.ok(job.resource_group);
  }
  assert.deepEqual(pipeline["windows-preview"].tags, pipeline.verify.tags);
  assert.equal(pipeline.verify.rules.at(-1).allow_failure, undefined, "a failed verify must still stop packaging");
  assert.ok(pipeline.verify.script.some(line => line.includes("--native-modules")));
  assert.ok(pipeline["windows-preview"].script.some(line => line.includes("audit-release-architecture.mjs --arch=$env:BUILD_ARCH")));
  assert.ok(pipeline.verify.artifacts.paths.includes("tests/.tmp/ci-host-proof.json"));
});

test("verify waits to be started until the project says a Windows runner exists", () => {
  // With no runner registered, an automatic verify left every push with a pipeline pending forever (audit
  // 2026-10-21, item 25). Same limited grammar as the workflow rules above.
  const verifyWhen = env => {
    for (const rule of pipeline.verify.rules) {
      const part = rule.if && /^\$([A-Z_]+) == "([^"]+)"$/.exec(rule.if);
      assert.ok(!rule.if || part, `Unsupported verify condition: ${rule.if}`);
      if (!part || env[part[1]] === part[2]) return rule.when;
    }
    return "never";
  };
  assert.equal(verifyWhen({}), "manual");
  assert.equal(verifyWhen({ WINDOWS_RUNNER_READY: "false" }), "manual");
  assert.equal(verifyWhen({ WINDOWS_RUNNER_READY: "true" }), "on_success");
});

test("Mac packaging performs its own checks without waiting for a Windows runner", () => {
  const commands = pipeline["macos-preview"].script;
  for (const command of ["npm run lint", "npm test", "npm run typecheck"]) {
    assert.ok(commands.indexOf(command) >= 0 && commands.indexOf(command) < commands.indexOf("npm run dist:mac"));
  }
  const mac = { ...nativeArm, platform: "darwin", runnerExecutableArch: "darwin/arm64" };
  assert.deepEqual(hostIssues(mac, { platform: "darwin", arch: "arm64" }), []);
  assert.ok(hostIssues({ ...mac, nodeArch: "x64", nodeBinaryArch: "x64" }, { platform: "darwin", arch: "arm64" }).length);
});
