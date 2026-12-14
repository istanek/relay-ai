#!/usr/bin/env node
/**
 * Reads a production build's server code and fails when it reads a name that nothing binds.
 *
 *   node scripts/check-built-references.mjs --build-dir=.next-release
 *
 * Why it exists: 2.9.0 and 3.0.0 shipped a server in which one call of an imported function had lost its import. The
 * source, lib/models/modelVision.ts, said `for (...; depth++, folder = dirname(folder))`; the build turned the first
 * `dirname` of the function into `(0,o.dirname)(n)` and left the one in the loop's header as a bare `dirname(c)`.
 * Nothing binds that name in the built file, so Load failed with "dirname is not defined" for every model whose
 * spark-model.json is a folder above it (the owner's split Qwen4, 2026-12-13). Typecheck, lint, the unit tests and the
 * UI suite all run the source or never reach that line, so none of them could see it.
 *
 * What it does: parses every built server file, finds the identifiers that resolve to no declaration in their file,
 * and takes away the names that are bound at run time: what Node defines globally, what a CommonJS file gets (require,
 * module), the bundler's own names, and the browser's globals, which page code carries into the server build. Whatever
 * is left is reported with its file, and the command exits 1. scripts/bundle.mjs ends every production build with it, so
 * `npm run build` fails on such a build, scripts/release.mjs stops before it writes the build stamp, and no installer is
 * packaged from it. A preview built the same way is checked too.
 *
 * When it reports a name: if it is a browser global that page code uses, add it to BROWSER below. Anything else is an
 * import the build did not bind. Change the source so that the build binds it, as modelVision.ts was changed (the step
 * out of the loop header), build again, and say in the commit what shape the build got wrong.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The parser and the scope analysis are the ones ESLint brings: resolved from ESLint, wherever npm put them.
const require = createRequire(createRequire(import.meta.url).resolve("eslint/package.json"));
/** What a CommonJS file is given, and the loaders bundled packages bring with them. */
const MODULE = ["require", "module", "exports", "__filename", "__dirname", "__nccwpck_require__", "__webpack_require__", "define"];
/** The bundler's own run-time names. */
const BUNDLER = /^(TURBOPACK_|__turbopack_|__next_|_ENTRIES$)/;
/** Browser globals. Page code is in the server build twice: client components rendered on the server, and functions the
 * built-in browser sends into a page as text. Neither runs these lines in Node. */
const BROWSER = ["window", "document", "self", "location", "history", "screen", "cookieStore", "localStorage", "sessionStorage", "indexedDB",
  "innerWidth", "innerHeight", "scrollX", "scrollY", "devicePixelRatio", "matchMedia", "getComputedStyle", "getSelection", "scrollTo", "open",
  "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback", "addEventListener", "removeEventListener", "reportError",
  "IntersectionObserver", "ResizeObserver", "MutationObserver", "NodeFilter", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement",
  "HTMLSelectElement", "HTMLCanvasElement", "HTMLImageElement", "HTMLVideoElement", "HTMLAnchorElement", "SVGElement", "DOMParser", "XMLSerializer",
  "Image", "Audio", "AudioContext", "OfflineAudioContext", "AudioWorkletNode", "MediaRecorder", "FileReader", "Notification", "Worker", "SharedWorker",
  "CSS", "KeyboardEvent", "MouseEvent", "PointerEvent", "ClipboardItem", "visualViewport", "speechSynthesis", "SpeechSynthesisUtterance"];
const KNOWN = new Set([...MODULE, ...BROWSER]);

/** The names one built file reads that nothing in it declares and nothing provides at run time, with how often. */
export function unboundReferences(text) {
  const espree = require("espree"), { analyze } = require("eslint-scope");
  const ast = espree.parse(text, { ecmaVersion: "latest", sourceType: "script", range: true });
  const counts = new Map();
  for (const reference of analyze(ast, { ecmaVersion: 2022, sourceType: "script" }).globalScope.through) {
    const name = reference.identifier.name;
    if (name in globalThis || KNOWN.has(name) || BUNDLER.test(name)) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

/** Every built server file under a build folder: its server/ and the copy inside standalone/, never packages or caches. */
export function builtServerFiles(build) {
  const walk = (dir, inServer) => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (["node_modules", "cache", "static", "diagnostics"].includes(name)) return [];
    if (statSync(path).isDirectory()) return walk(path, inServer || name === "server");
    return inServer && name.endsWith(".js") ? [path] : [];
  });
  return walk(build, false);
}

export function checkBuild(build) {
  const files = builtServerFiles(build), found = [], unreadable = [];
  for (const file of files) {
    let counts;
    try { counts = unboundReferences(readFileSync(file, "utf8")); } catch { unreadable.push(relative(build, file)); continue; }
    for (const [name, count] of counts) found.push({ name, count, file: relative(build, file).replaceAll("\\", "/") });
  }
  return { files: files.length, found, unreadable };
}

/** Reads a build and says what it found. 0: every name is bound. 1: an unbound name or an unreadable file. 2: no build there. */
export function reportBuild(build) {
  if (!existsSync(join(build, "server"))) { console.error(`No built server in ${build}. Build first, or name the build with --build-dir=<folder>.`); return 2; }
  const started = Date.now(), { files, found, unreadable } = checkBuild(build);
  // A build with nothing to read is not a clean build.
  if (!files) { console.error(`${build} holds no built server file.`); return 2; }
  for (const file of unreadable) console.error(`Could not parse ${file}`);
  for (const item of found) console.error(`${item.name} is read ${item.count} time(s) and bound nowhere in ${item.file}`);
  if (found.length || unreadable.length) {
    console.error(`\n${found.length} unbound name(s) in ${files} built server files. A browser global that page code uses goes into BROWSER in this script; `
      + "anything else is an import the build did not bind: change the source so that it does (lib/models/modelVision.ts shows one), and build again.");
    return 1;
  }
  console.log(`${files} built server files read in ${Date.now() - started} ms: every name is bound.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const option = process.argv.slice(2).find(arg => arg.startsWith("--build-dir="));
  process.exit(reportBuild(resolve(option ? option.slice("--build-dir=".length) : process.env.SPARK_BUILD_DIR || ".next")));
}
