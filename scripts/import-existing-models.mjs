// One-time, explicit migration helper. Uses the app's confined import API and
// preserves source files. Pass the running app's loopback URL.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
const base = new URL(process.argv[2]);
assert.ok(["127.0.0.1", "localhost"].includes(base.hostname));
async function api(path, body) {
  const response = await fetch(new URL(path, base), body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await response.json(); if (!response.ok) throw new Error(data.error); return data;
}
const library = await api("/api/model-library");
for (const model of library.externalModels) {
  if (model.loaded) { console.log(`Skipped loaded model: ${model.name}`); continue; }
  const { job } = await api("/api/model-library", { action: "import", file: model.file });
  console.log(`Import started: ${model.name}`); let last = 0;
  for (;;) {
    const status = (await api("/api/model-library")).downloads.find(item => item.id === job.id);
    if (status.status !== "downloading") {
      assert.equal(status.status, "completed", status.error);
      assert.equal(statSync(join(status.destination, basename(model.file))).size, model.bytes);
      assert.equal(statSync(model.file).size, model.bytes);
      console.log(`Imported: ${model.name}; original preserved; ${status.downloaded} bytes`); break;
    }
    if (Date.now() - last > 10000) { console.log(`${model.name}: ${Math.round(status.downloaded / status.total * 100)}%`); last = Date.now(); }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
const after = await api("/api/model-library");
console.log(JSON.stringify({ directory: after.settings.directory, remainingExternal: after.externalModels.length, completed: after.downloads.filter(job => job.status === "completed").length }));
