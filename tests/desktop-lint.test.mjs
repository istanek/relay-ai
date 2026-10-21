import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { tempWorkspace } from "./helpers.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = path => JSON.parse(readFileSync(join(root, path), "utf8").replace(/^\s*\/\/.*$/gm, ""));

test("lint applies the promise rules to the desktop shell and the Chrome extension", async () => {
  // `eslint --print-config electron/main.js` listed no rule at all, on the code with the most churn (audit
  // 2026-10-21, item 40).
  const eslint = new ESLint({ cwd: root });
  for (const file of ["electron/main.js", "electron/chrome-tab-bridge.js", "extensions/relay-tab/client.js", "extensions/relay-tab/background.js"]) {
    const { rules } = await eslint.calculateConfigForFile(join(root, file));
    assert.equal(rules["@typescript-eslint/no-floating-promises"]?.[0], 2, file);
    assert.equal(rules["@typescript-eslint/no-misused-promises"]?.[0], 2, file);
  }
  assert.deepEqual(json("tsconfig.desktop.json").include, ["electron/**/*.js", "extensions/**/*.js"]);
});

test("typecheck reads the desktop files that pass checkJs, and would catch a type error in them", t => {
  assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.typecheck, "tsc --noEmit && tsc --noEmit -p tsconfig.checkjs.json");
  const checked = json("tsconfig.checkjs.json");
  assert.equal(checked.compilerOptions.checkJs, true);
  for (const file of checked.include) assert.ok(existsSync(join(root, file)) && /^(?:electron|extensions)\/.+\.js$/.test(file), file);
  // The Chrome bridge and the extension's client, which the audit named first, are checked too since their options
  // objects got JSDoc (audit 2026-10-21, item 40).
  for (const file of ["electron/chrome-tab-bridge.js", "extensions/relay-tab/client.js"]) assert.ok(checked.include.includes(file), file);
  const tsc = project => spawnSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", project], { encoding: "utf8", windowsHide: true, timeout: 120_000 });
  // And they pass it here, not only in `npm run typecheck`: the GitLab verify job that runs that is started by hand,
  // so undoing the JSDoc they got (5 errors in the bridge, 2 in the client) has to fail the suite too.
  const own = tsc(join(root, "tsconfig.checkjs.json"));
  assert.equal(own.status, 0, own.stdout + own.stderr);
  // The same settings on a file with a mistake in it: the check is real, not a list nobody reads.
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const folder = join(temp.path, "checkjs"); mkdirSync(folder);
  writeFileSync(join(folder, "probe.js"), "/** @param {number} count */\nexport const twice = count => count * 2;\ntwice('three');\n");
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ extends: relative(folder, join(root, "tsconfig.checkjs.json")).replaceAll("\\", "/"), include: ["probe.js"] }));
  const result = tsc(folder);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /probe\.js\(3,7\): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'/);
});
