import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Compile the actual client component for server rendering; all imports still
// resolve to the real modules, without adding JSX support to the suite loader.
const source = readFileSync(new URL("../app/ActivityBar.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/from "([^"]+)"/g, (_, specifier) => `from ${JSON.stringify(specifier.startsWith("@/")
    ? new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href : import.meta.resolve(specifier))}`);
const { default: ActivityBar } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

test("terminal activity is labelled as history while preserving failed and completed steps", () => {
  const turns = [{ stages: [
    { id: "first", label: "Writing a file", state: "error", detail: "First attempt failed" },
    { id: "check", label: "Checking completion", state: "done" },
  ] }];
  const before = structuredClone(turns);
  const render = running => renderToStaticMarkup(createElement(ActivityBar, { turns, running, elapsed: 5 }));
  assert.match(render(true), /<strong>Checking completion<\/strong>/);
  const terminal = render(false);
  assert.match(terminal, /<strong>Run history<\/strong>/);
  assert.match(terminal, /Steps · 2 steps/);
  assert.doesNotMatch(terminal, /Checking completion|is-running|sp-tool-progress/);
  assert.deepEqual(turns, before, "Rendering terminal history must not clear or rewrite actual step evidence");
  assert.equal(renderToStaticMarkup(createElement(ActivityBar, { turns: [], running: false, elapsed: 0 })), "");
});
