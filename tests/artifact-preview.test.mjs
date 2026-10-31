import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:http";
import { createArtifactPreviewHost } from "../electron/artifact-preview.js";
import { tempWorkspace } from "./helpers.mjs";

test("HTML preview serves relative modules on a stable separate origin until app shutdown", async () => {
  const temp = tempWorkspace(), opened = [], host = createArtifactPreviewHost(async url => opened.push(url));
  try {
    mkdirSync(join(temp.path, "site"));
    writeFileSync(join(temp.path, "site/index.html"), '<script type="module" src="app.js"></script>');
    writeFileSync(join(temp.path, "site/app.js"), 'import {answer} from "./metrics.mjs"; document.body.textContent=answer;');
    writeFileSync(join(temp.path, "site/metrics.mjs"), 'export const answer="6 tasks";');
    const first = await host.open(join(temp.path, "site/index.html"), temp.path);
    assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/index\.html$/);
    assert.equal(first.preview, "static");
    const response = await fetch(first.url); assert.equal(response.status, 200);
    assert.match(await response.text(), /type="module"/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const module = await fetch(new URL("metrics.mjs?v=1", first.url));
    assert.match(module.headers.get("content-type"), /javascript/); assert.equal(module.status, 200);
    const again = await host.open(join(temp.path, "site/index.html"), temp.path);
    assert.equal(again.url, first.url, "reopening retains the origin and browser localStorage");
    assert.deepEqual(opened, [first.url, first.url]);
    const head = await fetch(first.url, { method: "HEAD" }); assert.equal(head.status, 200); assert.equal(await head.text(), "");
    await host.shutdown();
    await assert.rejects(fetch(first.url));
    await assert.rejects(host.open(join(temp.path, "site/index.html"), temp.path), /closing/);
  } finally { await host.shutdown(); await temp.cleanup(); }
});

test("preview rejects sibling workspace files, secrets, symlink escapes, foreign origins and backend writes", async () => {
  const temp = tempWorkspace(), host = createArtifactPreviewHost(async () => {});
  try {
    mkdirSync(join(temp.path, "site")); mkdirSync(join(temp.path, "private"));
    writeFileSync(join(temp.path, "site/index.html"), "<h1>Preview</h1>");
    writeFileSync(join(temp.path, "private/secret.json"), '{"secret":"outside"}');
    writeFileSync(join(temp.path, "site/.env"), "SECRET=hidden");
    writeFileSync(join(temp.path, "site/server.mjs"), "throw new Error('This server is never executed');");
    symlinkSync(join(temp.path, "private"), join(temp.path, "site/escape"), process.platform === "win32" ? "junction" : "dir");
    const { url } = await host.open(join(temp.path, "site/index.html"), temp.path);
    for (const path of ["../private/secret.json", ".env", "escape/secret.json", "%2e%2e%2fprivate%2fsecret.json", "api/data"]) {
      const response = await fetch(new URL(path, url)); assert.equal(response.status, 404, path); assert.doesNotMatch(await response.text(), /outside|SECRET=/);
    }
    assert.equal((await fetch(url, { headers: { origin: "https://foreign.example" } })).status, 403);
    const forgedHost = await new Promise((resolve, reject) => {
      const req = request(url, { headers: { host: "foreign.example" } }, response => { response.resume(); resolve(response.statusCode); });
      req.on("error", reject); req.end();
    });
    assert.equal(forgedHost, 403);
    assert.equal((await fetch(url, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    const post = await fetch(url, { method: "POST" }); assert.equal(post.status, 405); assert.match(await post.text(), /project's server/);
    assert.equal((await fetch(new URL("/", url))).status, 404, "the secret path prefix is required");
    await assert.rejects(host.open(join(temp.path, "site/server.mjs"), temp.path), /HTML file/);
  } finally { await host.shutdown(); await temp.cleanup(); }
});
