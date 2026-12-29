/** Whether a recorded call worked with a file the user named as an input. Pure rules over the call and the text of the
 * scripts it runs: they open no input, grant nothing, and say only that the file was used, never that it was used well.
 * read_file has its own proof with pages and hashes (lib/review/sourceReadEvidence.ts) and is not judged here. */
import { posix, resolve } from "node:path";
import { toolSpec } from "../tools/toolRegistry";

export type RecordedCall = { name: string; arguments: string; result: string };
/** present: a file stands at the named place. text: the text of a workspace file, or "" where there is none to read. */
export type InputPlace = { root: string; present: boolean; text: (path: string) => string };

/** Tools other than read_file that open what their arguments name, in the workspace or outside it. A search and a list only find it. */
const opens = (name: string) => name === "view_image" || name === "fetch_page"
  || (["computer", "browser", "accounts", "setup"].includes(toolSpec(name).group ?? "") && !/search|list|install/.test(name));
/** How far a command is followed: a package script, the script it starts and one that script loads. */
const DEPTH = 3, FILES = 40;

const slashes = (text: string) => text.replace(/\\+/g, "/");
const key = (path: string) => process.platform === "win32" ? slashes(path).toLowerCase() : slashes(path);

/** Whether a text points at the file: by its path, by its name alone, or by every file of its kind. A name behind a
 * different folder is a different file, unless nothing stands at the place the user named. */
export function namesFile(text: string, target: string, root: string, present = true) {
  const plain = slashes(text), wanted = key(target).replace(/^\.\//, ""), name = posix.basename(wanted), kind = posix.extname(name);
  const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(?:\\*|["'\x60])${literal(kind)}(?![\\w.])`, "i").test(plain)) return true;
  for (const [found] of plain.matchAll(new RegExp(`[\\w./~:$%{}-]*${literal(name)}(?![\\w-]|\\.\\w)`, "gi"))) {
    const path = key(found).replace(/^(?:\.{1,2}\/)+/, "");
    if (posix.basename(path) !== name) continue;
    // A folder held in a variable cannot be told apart here.
    if (!present || !path.includes("/") || /[$%{}~]/.test(path) || `/${wanted}`.endsWith(`/${path}`)
      || key(resolve(root, path)) === key(resolve(root, wanted))) return true;
  }
  return false;
}

/** Parts of a command that only look whether a file is there or at a few of its lines. */
const LOOKS = /^\s*(?:ls|dir|echo|printf|test|stat|wc|head|tail|Test-Path|Get-Item|Get-ChildItem|Resolve-Path|Write-Output|Write-Host)\s+(?![=(.])/i;
/** The file itself cut to some lines. "The first ten after sorting" goes through all of it. */
const SOME_LINES = new RegExp("^\\s*(?:cat|type|gc|Get-Content|Import-Csv)\\s[^|]*"
  + "(?:\\s-(?:TotalCount|First|Head|Last|Tail)\\b|\\|\\s*(?:head|tail|select(?:-object)?\\s+-(?:first|last))\\b)", "i");

/** A comparison command must name both sides as separate arguments. This is
 * evidence of an agent check only. Never run, expand or interpret a shell here. */
export function comparisonCommand(command: string, output: string, sources: ReadonlySet<string>) {
  if (!sources.size || LOOKS.test(command) || /[|;&`$<>\r\n]/.test(command)
    || /^\s*(?:cat|type|gc|Get-Content|more|less|true|exit|return)\s/i.test(command)) return false;
  const args = command.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
  const paths = new Set(args.slice(1).map(arg => key(arg.replace(/^["']|["']$/g, "").replace(/^\.[/\\]/, ""))));
  return paths.has(output) && [...sources].every(path => paths.has(path));
}

function commandUsesInput(command: string, target: string, place: InputPlace) {
  const parts = command.split(/&&|\|\||;|\n/).filter(part => !LOOKS.test(part) && !SOME_LINES.test(part)).join("\n");
  const seen = new Set<string>();
  let texts = [parts + (/\b(?:npm|pnpm|yarn|bun)\b/.test(parts) ? " package.json" : "")];
  for (let depth = 0; depth < DEPTH && texts.length; depth += 1) {
    if (texts.some(text => namesFile(text, target, place.root, place.present))) return true;
    const named = texts.flatMap(text => slashes(text).match(/[\w./-]*\w\.[a-z]\w{0,11}(?![\w/])/gi) ?? []).map(path => path.replace(/^(?:\.\/)+/, ""));
    texts = [];
    for (const path of named) if (!seen.has(path) && seen.size < FILES) { seen.add(path); texts.push(place.text(path)); }
    texts = texts.filter(Boolean);
  }
  return texts.some(text => namesFile(text, target, place.root, place.present));
}

/** For successful calls only; the caller drops failed and interrupted ones. */
export function callUsesInput(call: RecordedCall, target: string, place: InputPlace) {
  let args: Record<string, unknown>;
  try { args = JSON.parse(call.arguments); } catch { return false; }
  if (!args || typeof args !== "object") return false;
  if (call.name === "run_command") return typeof args.command === "string" && commandUsesInput(args.command, target, place);
  if (!opens(call.name) || (call.name === "computer_files" && args.action !== "read")) return false;
  const named = Object.values(args).filter(value => typeof value === "string").join("\n");
  return namesFile(named, target, place.root, place.present) || (!place.present && namesFile(call.result, target, place.root, false));
}
