import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { createArtifactPreviewHost } from "../electron/artifact-preview.js";
import { tempWorkspace } from "./helpers.mjs";

const temp = tempWorkspace(), output = join(dirname(fileURLToPath(import.meta.url)), ".tmp/html-artifact-preview");
mkdirSync(output, { recursive: true });
const executablePath = process.env.SPARK_UI_BROWSER || (process.platform === "win32"
  ? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) : undefined);
const host = createArtifactPreviewHost(async () => {});
let browser;
try {
  writeFileSync(join(temp.path, "index.html"), '<h1>Team Task Board</h1><div id="summary"></div><button id="done">Complete T3</button><div id="tasks"></div><script type="module" src="app.js"></script>');
  writeFileSync(join(temp.path, "metrics.mjs"), 'export const metrics = done => `6 tasks · ${done ? 3 : 2} done · ${done ? "38.5" : "30.8"}%`;');
  writeFileSync(join(temp.path, "app.js"), 'import {metrics} from "./metrics.mjs"; const render=()=>{document.querySelector("#summary").textContent=metrics(localStorage.getItem("done")); document.querySelector("#tasks").innerHTML=Array.from({length:6},(_,i)=>`<p class="task-card">T${i+1}</p>`).join("");}; document.querySelector("#done").onclick=()=>{localStorage.setItem("done","1");render();};render();');
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext(); const page = await context.newPage();
  await page.goto(pathToFileURL(join(temp.path, "index.html")).href);
  assert.equal(await page.locator(".task-card").count(), 0, "reproduce standard Chrome file:// module failure");
  const { url } = await host.open(join(temp.path, "index.html"), temp.path);
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(url); await page.getByText("6 tasks · 2 done · 30.8%", { exact: true }).waitFor();
  assert.equal(await page.locator(".task-card").count(), 6);
  await page.getByRole("button", { name: "Complete T3" }).click(); await page.reload();
  await page.getByText("6 tasks · 3 done · 38.5%", { exact: true }).waitFor();
  const again = await host.open(join(temp.path, "index.html"), temp.path); assert.equal(again.url, url);
  await page.goto(again.url); await page.getByText("6 tasks · 3 done · 38.5%", { exact: true }).waitFor();
  await page.screenshot({ path: join(output, "module-preview.png") });
  assert.deepEqual(errors, []);
  console.log("HTML module preview: six visible tasks, imported metrics, localStorage reload and repeated open passed in a standard browser.");
} finally { await browser?.close(); await host.shutdown(); await temp.cleanup(); }
