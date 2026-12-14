import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempWorkspace } from "./helpers.mjs";
import { builtServerFiles, checkBuild, unboundReferences } from "../scripts/check-built-references.mjs";

// 2.9.0 and 3.0.0 shipped a server in which one call of an imported function had lost its import ("dirname is not
// defined" on Load). The source was right, so only reading the build can see it.
const root = fileURLToPath(new URL("..", import.meta.url));
// The built lines of lib/models/modelVision.ts as 3.0.0 shipped them, and as a build that binds every call writes them.
const SHIPPED = 'module.exports=[1,(e,n,t)=>{var o=e.i(2);let c=(0,o.dirname)(n);for(let e=0;e<8&&c!==(0,o.resolve)(t);e++,c=dirname(c)){}}];';
const BOUND = 'module.exports=[1,(e,n,t)=>{var o=e.i(2);let c=(0,o.dirname)(n);for(let e=0;e<8&&c!==(0,o.resolve)(t);e++,c=(0,o.dirname)(c)){}}];';

test("a call that lost its import is found by name, and a call the build bound is not", () => {
  assert.deepEqual([...unboundReferences(SHIPPED)], [["dirname", 1]]);
  assert.deepEqual([...unboundReferences(BOUND)], []);
  assert.deepEqual([...unboundReferences("function a(){return join(x,y)+join(x,y)}let x=1;")], [["join", 2], ["y", 2]]);
});

test("names that are bound at run time are not reported: Node's, a module's, the bundler's and the browser's", () => {
  const provided = `const fs=require("fs");module.exports=[process.env.A,Buffer.from(""),globalThis.x,console.log,setTimeout,fetch,URL,structuredClone,
    __filename,__nccwpck_require__,TURBOPACK_CHUNK_BASE_PATH,_ENTRIES,
    typeof window<"u"&&window.innerWidth,document.title,self,location.href,requestAnimationFrame,IntersectionObserver,NodeFilter,getSelection,scrollX,cookieStore];`;
  assert.deepEqual([...unboundReferences(provided)], []);
  // A name the file declares itself is bound, in whatever way it declares it.
  assert.deepEqual([...unboundReferences("function f(a){let b=a;class C{}var d=()=>b;try{}catch(e){d(e)}return new C(f,b,d)}")], []);
});

test("a build is read where its server code is, in the copy an installer packages too, and nowhere else", () => {
  const temp = tempWorkspace();
  try {
    const put = (path, text) => { mkdirSync(dirname(join(temp.path, path)), { recursive: true }); writeFileSync(join(temp.path, path), text); };
    put("server/chunks/lib_models.js", SHIPPED); put("server/chunks/ssr/page.js", BOUND); put("server/app/api/route.js", BOUND);
    put("standalone/.next-release/server/chunks/lib_models.js", SHIPPED);
    // Not the app's server code: packages, the build cache, the browser's files, and files outside server/.
    put("standalone/node_modules/pkg/server/index.js", SHIPPED); put("cache/server/old.js", SHIPPED); put("static/chunks/client.js", SHIPPED); put("other.js", SHIPPED);
    assert.equal(builtServerFiles(temp.path).length, 4);
    const result = checkBuild(temp.path);
    assert.equal(result.files, 4); assert.deepEqual(result.unreadable, []);
    assert.deepEqual(result.found.map(item => [item.name, item.count, item.file]).sort(),
      [["dirname", 1, "server/chunks/lib_models.js"], ["dirname", 1, "standalone/.next-release/server/chunks/lib_models.js"]]);
    put("server/chunks/broken.js", "module.exports=[");
    assert.deepEqual(checkBuild(temp.path).unreadable.map(path => path.replaceAll("\\", "/")), ["server/chunks/broken.js"], "a file that cannot be read is said, not passed over");
  } finally { temp.cleanup(); }
});

test("the command fails a build with an unbound name, passes a clean one, and refuses a folder with no build", () => {
  const temp = tempWorkspace();
  try {
    const run = build => spawnSync(process.execPath, ["scripts/check-built-references.mjs", `--build-dir=${build}`], { cwd: root, encoding: "utf8", windowsHide: true });
    const bad = join(temp.path, "bad"), good = join(temp.path, "good"), empty = join(temp.path, "empty");
    for (const [build, text] of [[bad, SHIPPED], [good, BOUND]]) { mkdirSync(join(build, "server", "chunks"), { recursive: true }); writeFileSync(join(build, "server", "chunks", "a.js"), text); }
    mkdirSync(join(empty, "server"), { recursive: true });
    const failed = run(bad);
    assert.equal(failed.status, 1); assert.match(failed.stderr, /dirname is read 1 time\(s\) and bound nowhere in server\/chunks\/a\.js/);
    assert.match(failed.stderr, /an import the build did not bind/);
    const passed = run(good);
    assert.equal(passed.status, 0, passed.stderr); assert.match(passed.stdout, /1 built server files read in \d+ ms: every name is bound\./);
    assert.equal(run(empty).status, 2, "a build with nothing to read is not a clean build");
    assert.equal(run(join(temp.path, "absent")).status, 2);
  } finally { temp.cleanup(); }
});
