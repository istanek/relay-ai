import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import test from "node:test";
import {fakeProvider, reply} from "./helpers.mjs";
import {removeTreeSync} from "../lib/platform/removeTree.ts";

function plan() {
  const ops = "BT /F1 14 Tf 5 45 Td (Single synthetic floor plan) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + ops.length + " >>\nstream\n" + ops + "endstream",
  ];
  let pdf = "%PDF-1.7\n", table = "0000000000 65535 f \n";
  objects.forEach((obj,i) => {
    table += String(pdf.length).padStart(10,"0") + " 00000 n \n";
    pdf += (i+1) + " 0 obj\n" + obj + "\nendobj\n";
  });
  return Buffer.from(pdf + "xref\n0 6\n" + table + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF\n");
}

test("plan-only CLI checks locally then binds one original PDF and one user message to the selected model", async t => {
  const root = mkdtempSync(join(tmpdir(), "relay-plan-"));
  t.after(() => removeTreeSync(root,{force:true,maxRetries:5}));
  const server = await fakeProvider((_,res) => reply(res,{content:"No render is available in this test."}));
  t.after(() => server.close());
  const pdf = join(root, "unpublished-test-name.pdf"), out = join(root, "run");
  const tool = name => join(root, name + (process.platform === "win32" ? ".exe" : ""));
  writeFileSync(pdf,plan());
  for (const name of ["blender","pdftoppm"]) writeFileSync(tool(name),"");
  const call = (action, url = server.url) => promisify(execFile)(process.execPath, [
    "--experimental-strip-types", "scripts/scene-plan.mjs", action, "--pdf", pdf, "--out",out,
    "--connection","planfixture","--model","plan-test","--blender",tool("blender"),"--pdftoppm",tool("pdftoppm"),
  ], {windowsHide:true, timeout:60000,env:{...process.env, LLM_ENDPOINTS:"planfixture",
    LLM_PLANFIXTURE_TYPE:"openai", LLM_PLANFIXTURE_URL:url, LLM_PLANFIXTURE_EXTRA_URLS:"",
    LLM_PLANFIXTURE_CONTEXT_TOKENS:"65536", LLM_PLANFIXTURE_KEY:"fake-key-never-copy"}});
  await assert.rejects(call("--check","https://public.invalid/v1"), /not approved/);
  const check = await call("--check");
  assert.match(check.stdout, /"attachments":\["document"\]/);
  assert.equal(existsSync(out),false);
  assert.equal(server.requests.length,0);
  // A deliberately incomplete reply may give a non-zero exit. In either case the receipt must exist.
  const exit = await call("--run").then(()=>0,e=>{
    assert.equal(e.code,1,e.stderr);
    assert.ok(existsSync(join(out,"receipt.json")), e.stderr);
    return e.code;
  });
  const result = JSON.parse(readFileSync(join(out,"receipt.json")));
  assert.equal(exit,result.status==="completed"?0:1);
  assert.equal(result.userTurns,1);
  assert.ok(result.sourceUnchanged);
  assert.equal(result.source, JSON.parse(check.stdout.trim().split("\n").at(-1)).source);
  assert.deepEqual(readFileSync(join(out,"workspace","plan.pdf")),plan());
  assert.ok(server.requests.length && result.usage.length);
  assert.ok(result.usage.every(r => r.endpoint==="planfixture" && r.model==="plan-test"));
  assert.match(JSON.stringify(server.requests), /Single synthetic floor plan/);
  assert.doesNotMatch(JSON.stringify(server.requests), /unpublished-test-name|fake-key-never-copy/);
  await assert.rejects(call("--run"),/new output directory/);
});
