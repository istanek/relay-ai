import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * Scroll, typing and streaming smoothness on a long conversation, measured in the
 * real Electron shell (hidden window) against a build. A seeded 38-turn chat with
 * long markdown replies and code, plus live turns through a fake provider; each
 * scenario runs SPARK_PERF_REPS times (medians) and once more under the CPU
 * profiler for attribution. Writes the full JSON to SPARK_PERF_OUT, so the same
 * script compares a before and an after build.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-scroll-perf.mjs
 *
 * Optional: SPARK_PERF_OUT (default tests/.tmp/ui-scroll-perf/results.json), SPARK_PERF_REPS (3),
 * SPARK_PERF_SCROLL_PX (15000), SPARK_PERF_SCROLL_SPEED (px/s, 3000), SPARK_PERF_SKIP_PROFILE=1.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const BUILD = buildDirectory(root, ".next-check");
const SEED_TURNS = 38;

// --- deterministic fixture text ---------------------------------------------

const rng = seed => { let s = (seed * 2654435761) >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; };
const int = (r, n) => Math.floor(r() * n);
const pick = (r, list) => list[int(r, list.length)];
const NOUNS = "agent answer budget cache chunk client commit config context cursor delta draft endpoint entry event fetch file frame handle header history index input layout ledger limit list marker memory message model module node offset output page panel parser patch path plan poll preview profile prompt queue reader receipt render reply request result review route runner schema scroll server session signal snapshot source span stage state step stream summary table task thread token tool trace turn update value view window worker workspace".split(" ");
const VERBS = "keeps reads writes checks sends stores returns renders parses streams merges splits updates skips reuses measures compares retries waits follows".split(" ");
const GLUE = "the a each every this that its our the the one two several small large long stable fresh stale visible current previous next final local remote quickly safely again later first only still never before after while during between across inside without".split(" ");
const word = r => r() < 0.45 ? pick(r, NOUNS) : r() < 0.4 ? pick(r, VERBS) : pick(r, GLUE);
function sentence(r, length = 9 + int(r, 14)) {
  const words = Array.from({ length }, () => word(r));
  if (r() < 0.3) words[int(r, length)] = `\`${pick(r, NOUNS)}${pick(r, ["Id", "Ref", "State", "()", ".ts", "_count"])}\``;
  if (r() < 0.25) { const at = int(r, length); words[at] = `**${words[at]}**`; }
  const text = words.join(" ");
  return text[0].toUpperCase() + text.slice(1) + pick(r, [".", ".", ".", ":", "?"]).replace(":", ".");
}
const title = r => Array.from({ length: 2 + int(r, 3) }, () => pick(r, NOUNS)).join(" ").replace(/^./, c => c.toUpperCase());
const camel = r => pick(r, NOUNS) + pick(r, NOUNS).replace(/^./, c => c.toUpperCase());
const snake = r => `${pick(r, NOUNS)}_${pick(r, NOUNS)}`;
const pascal = r => camel(r).replace(/^./, c => c.toUpperCase());

/** Plausible code, so highlight.js has real tokens to classify. */
function codeBlock(r, lang, lines) {
  const out = [], n = () => 1 + int(r, 900), w = () => pick(r, NOUNS);
  while (out.length < lines) {
    if (lang === "python") {
      if (r() < 0.2) out.push(`class ${pascal(r)}:`, `    """${sentence(r, 7)}"""`, "", `    def __init__(self, ${w()}, limit=${n()}):`, `        self.${w()} = ${w()}`, `        self.limit = limit`, "");
      const a = w(), b = w();
      out.push(`def ${snake(r)}(${a}, ${b}=None, *, retries=${1 + int(r, 5)}):`, `    """${sentence(r, 8)}"""`, `    ${b} = ${b} or []`);
      for (let i = 3 + int(r, 7); i > 0; i -= 1) out.push(...pick(r, [
        () => [`    for item in ${a}:`, `        if item.${w()} > ${n()} and not item.${w()}:`, `            ${b}.append(item)`],
        () => [`    # ${sentence(r, 8)}`],
        () => [`    result = [x * ${n()} for x in ${b} if x.${w()} is not None]`],
        () => [`    path = Path(${a}.root) / f"${w()}-{${a}.${w()}}.json"`],
        () => [`    try:`, `        data = json.loads(path.read_text(encoding="utf-8"))`, `    except (OSError, ValueError) as error:`, `        log.warning("${sentence(r, 5).slice(0, -1)}: %s", error)`],
        () => [`    total = sum(entry.get("${w()}", 0) for entry in ${b})`],
      ])());
      out.push(`    return {"${w()}": ${n()}, "items": ${b}, "ok": True}`, "");
    } else {
      const typed = lang === "ts", a = w(), b = w();
      if (typed && r() < 0.35) out.push(`export interface ${pascal(r)} {`, `  id: string;`, `  ${w()}: number;`, `  ${w()}?: ${pascal(r)}[];`, `  state: "idle" | "running" | "done";`, `}`, "");
      out.push(typed ? `export async function ${camel(r)}(${a}: ${pascal(r)}, ${b}: Options = {}): Promise<Result<number>> {` : `export async function ${camel(r)}(${a}, ${b} = {}) {`);
      for (let i = 3 + int(r, 7); i > 0; i -= 1) out.push(...pick(r, [
        () => [`  const response = await fetch(\`/api/${w()}/\${${a}.id}\`, { method: "POST", headers: { "content-type": "application/json" } });`, `  if (!response.ok) throw new Error("${sentence(r, 5).slice(0, -1)}");`],
        () => [`  // ${sentence(r, 9)}`],
        () => [`  for (const item of ${b}.items ?? []) {`, `    if (item.${w()} === ${n()}) continue;`, `    total += item.size * ${n()};`, `  }`],
        () => [`  const ${camel(r)} = ${a}.${w()}.filter(entry => entry.${w()} !== ${n()}).map(entry => ({ ...entry, score: entry.score / ${n()} }));`],
        () => [`  let ${w()}Count = ${n()}, label = "${w()}-${n()}";`],
        () => [`  ${b}.seen${typed ? "!" : ""}.add(\`${w()}:\${${a}.id}\`);`],
        () => [`  if (${a}.state === "running" && Date.now() - started > ${n()} * 1000) {`, `    return { ok: false, reason: "${sentence(r, 4).slice(0, -1)}" };`, `  }`],
      ])());
      out.push(`  return { ok: true, count: ${n()}, name: "${w()}" };`, `}`, "");
    }
  }
  return `\`\`\`${lang}\n${out.slice(0, lines).join("\n")}\n\`\`\``;
}

/** One agent reply: 800-1500 words of prose with headings, lists, a table and 1-3 code blocks of 30-80 lines. */
function markdownReply(seed, marker = "") {
  const r = rng(seed), target = 800 + int(r, 700), blocks = 1 + int(r, 3), parts = [];
  let words = 0, code = 0;
  const para = (count = 3 + int(r, 4)) => { const text = Array.from({ length: count }, () => sentence(r)).join(" "); words += text.split(/\s+/).length; parts.push(text); };
  const list = (ordered, count = 4 + int(r, 4)) => { const items = Array.from({ length: count }, (_, i) => `${ordered ? `${i + 1}.` : "-"} **${title(r)}**: ${sentence(r)}`); words += items.join(" ").split(/\s+/).length; parts.push(items.join("\n")); };
  const block = () => { const lines = 30 + int(r, 51); code += lines; parts.push(codeBlock(r, pick(r, ["ts", "python", "js"]), lines)); };
  const table = () => {
    const rows = Array.from({ length: 4 + int(r, 3) }, () => `| ${title(r)} | ${pick(r, VERBS)} ${pick(r, NOUNS)} | ${pick(r, ["low", "medium", "high"])} | \`${camel(r)}\` |`);
    words += rows.join(" ").split(/\s+/).length; parts.push(["| Area | Change | Risk | Symbol |", "| --- | --- | --- | ---: |", ...rows].join("\n"));
  };
  if (marker) parts.push(marker);
  para(); parts.push(`## ${title(r)}`); para(); list(false); parts.push(`### ${title(r)}`); block(); para(); table();
  parts.push(`## ${title(r)}`); list(true);
  if (blocks >= 2) { block(); para(); }
  parts.push(`### ${title(r)}`); para();
  if (blocks === 3) block();
  for (let i = 0; words < target; i += 1) { if (i % 3 === 2) parts.push(`### ${title(r)}`); para(); }
  return { text: parts.join("\n\n"), words, codeLines: code, codeBlocks: blocks };
}

/** The reply streamed in scenario E: ~3000 characters with a list and a code block. */
function streamedReply() {
  const r = rng(4242), parts = ["## Streaming pass", Array.from({ length: 4 }, () => sentence(r)).join(" "),
    Array.from({ length: 5 }, (_, i) => `${i + 1}. **${title(r)}**: ${sentence(r)}`).join("\n"), codeBlock(r, "ts", 22)];
  while (parts.join("\n\n").length < 2950) parts.push(Array.from({ length: 2 }, () => sentence(r)).join(" "));
  return `${parts.join("\n\n")}\n\nStream finished.`;
}
const question = seed => { const r = rng(seed + 900); return `${pick(r, ["How should", "Can we make", "Why does", "What if"])} the ${pick(r, NOUNS)} ${pick(r, NOUNS)} ${pick(r, VERBS).replace(/s$/, "")} ${pick(r, GLUE)} ${pick(r, NOUNS)} in this ${pick(r, NOUNS)}?`; };

// --- seeding (child process, so no DB handle stays open) ---------------------

if (process.argv.includes("--seed")) {
  const lib = name => import(pathToFileURL(join(root, "lib", `${name}.ts`)).href);
  const db = await lib("storage/db"), { beginRun } = await lib("agent/runs"), { buildReceipt } = await lib("storage/receipts"), { getBot } = await lib("team/bots"), { botIdentity } = await lib("team/botTypes");
  const conversation = db.createConversation("Perf fixture: long agent conversation");
  const bot = JSON.stringify(botIdentity(getBot(conversation.bot_id)));
  const totals = { turns: 0, toolTurns: 0, words: 0, codeLines: 0, codeBlocks: 0, chars: 0 };
  for (let turn = 0; turn < SEED_TURNS; turn += 1) {
    const answer = markdownReply(turn + 1), entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "test", "fixture-model"), runId = entry.run.id;
    db.addMessage(conversation.id, "user", question(turn), { runId });
    // Every fourth turn went through a tool, as a real agent run does: an assistant round with the call, its result, then the answer.
    if (turn % 4 === 1) {
      const callId = `seed_call_${turn}`, name = turn % 8 === 1 ? "list_files" : "read_file";
      db.addMessage(conversation.id, "assistant", "Looking at the workspace first.", { runId, botSnapshot: bot, toolCalls: JSON.stringify([{ id: callId, type: "function", function: { name, arguments: name === "list_files" ? "{}" : JSON.stringify({ path: "src/index.ts" }) } }]) });
      db.addMessage(conversation.id, "tool", JSON.stringify(name === "list_files" ? { entries: Array.from({ length: 12 }, (_, i) => `src/file-${i}.ts`) } : { path: "src/index.ts", content: "export {};\n" }),
        { runId, toolCallId: callId, name, detail: name === "list_files" ? "12 entries" : "src/index.ts · 1 line", state: "done" });
      totals.toolTurns += 1;
    }
    db.addMessage(conversation.id, "assistant", answer.text, { runId, botSnapshot: bot });
    entry.dispose();
    const tokens = Math.round(answer.text.length / 4);
    db.finishRun(runId, "completed", "", { ms: 20000 + turn * 137, completionTokens: tokens, promptTokens: 9000 + turn * 1500, tokensPerSecond: 42, estimated: false, model: "fixture-model", endpoint: "test", rounds: turn % 4 === 1 ? 2 : 1, toolCalls: turn % 4 === 1 ? 1 : 0 });
    db.saveReceipt(runId, buildReceipt(runId));
    Object.assign(totals, { turns: totals.turns + 1, words: totals.words + answer.words, codeLines: totals.codeLines + answer.codeLines, codeBlocks: totals.codeBlocks + answer.codeBlocks, chars: totals.chars + answer.text.length });
  }
  db.closeDb();
  console.log(`SEED ${JSON.stringify({ conversationId: conversation.id, ...totals })}`);
  process.exit(0);
}

// --- statistics ----------------------------------------------------------------

const round = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
const percentile = (values, p) => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)] : null; };
const median = values => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); if (!sorted.length) return null; const mid = sorted.length >> 1; return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };
const sum = values => values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
/** Median of every numeric leaf across repetitions; booleans become "k/n". */
function medianShape(list) {
  const first = list.find(item => item !== undefined && item !== null);
  if (typeof first === "number") return round(median(list));
  if (typeof first === "boolean") return `${list.filter(item => item === true).length}/${list.filter(item => typeof item === "boolean").length}`;
  if (first && typeof first === "object" && !Array.isArray(first)) return Object.fromEntries(Object.keys(first).map(key => [key, medianShape(list.map(item => item?.[key]))]).filter(([, value]) => value !== undefined));
  return undefined;
}
function frameStats(frames, window = [-Infinity, Infinity]) {
  const inside = frames.filter(t => t >= window[0] && t <= window[1]), intervals = inside.slice(1).map((t, i) => t - inside[i]);
  const vsync = 1000 / 60;
  return { frames: inside.length, p50: round(percentile(intervals, 50)), p95: round(percentile(intervals, 95)), max: round(Math.max(0, ...intervals)),
    over33: intervals.filter(value => value > 33.4).length, over50: intervals.filter(value => value > 50).length,
    dropped: sum(intervals.map(value => Math.max(0, Math.round(value / vsync) - 1))) };
}
function loafStats(entries) {
  const scripts = entries.flatMap(entry => entry.scripts);
  const end = entry => entry.startTime + entry.duration;
  return { count: entries.length, max: round(Math.max(0, ...entries.map(entry => entry.duration))), total: round(sum(entries.map(entry => entry.duration))),
    blockingTotal: round(sum(entries.map(entry => entry.blockingDuration))), blockingMax: round(Math.max(0, ...entries.map(entry => entry.blockingDuration))),
    scriptMs: round(sum(scripts.map(script => script.duration))), forcedLayoutMs: round(sum(scripts.map(script => script.forcedStyleAndLayoutDuration))),
    renderMs: round(sum(entries.map(entry => entry.renderStart ? end(entry) - entry.renderStart : 0))), styleLayoutMs: round(sum(entries.map(entry => entry.styleAndLayoutStart ? end(entry) - entry.styleAndLayoutStart : 0))) };
}
const longtaskStats = entries => ({ count: entries.length, max: round(Math.max(0, ...entries.map(entry => entry.duration))), total: round(sum(entries.map(entry => entry.duration))) });

// --- source attribution for a build without source maps ---------------------------

/**
 * Turbopack scope-hoists the page and its packages into one minified module, so a
 * position in a chunk is mapped by anchors: string literals that occur exactly once in
 * the chunk and in exactly one source (a package under node_modules, or an app/ or
 * lib/ file). A position belongs to the nearest anchor before it; "confident" when
 * the next anchor agrees. Heuristic, but stable between builds of the same sources.
 */
const PACKAGE = /^(react-dom|scheduler|react-markdown|remark-.+|rehype-.+|lowlight|highlight\.js|unified|vfile.*|micromark.*|mdast-.+|hast-.+|hastscript|unist-.+|property-information|.+-separated-tokens|decode-named-character-reference|character-entities.*|character-reference-invalid|devlop|zwitch|trim-lines|html-url-attributes|style-to-.+|inline-style-parser|estree-util-.+|markdown-table|ccount|longest-streak|trough|bail|is-plain-obj|extend|escape-string-regexp|web-namespaces|html-void-elements)$/;
const GROUPS = [
  [/^(highlight\.js|lowlight|rehype-highlight|hast-util-to-text)$/, "syntax highlighting (rehype-highlight/lowlight/highlight.js)"],
  [/^(remark-gfm|micromark-extension-gfm.*|mdast-util-gfm.*|markdown-table|ccount|longest-streak|escape-string-regexp)$/, "markdown: GFM extensions"],
  [/^(micromark.*|mdast-util-from-markdown|remark-parse|decode-named-character-reference|character-entities.*|character-reference-invalid|mdast-util-to-string)$/, "markdown: parse (micromark/mdast)"],
  [/^(mdast-util-to-hast|remark-rehype|trim-lines|unist-.+)$/, "markdown: mdast to hast"],
  [/^(react-markdown|hast-util-to-jsx-runtime|property-information|.+-separated-tokens|style-to-.+|inline-style-parser|html-url-attributes|estree-util-.+|hast-util-whitespace|unified|vfile.*|trough|bail|is-plain-obj|extend|devlop|zwitch|web-namespaces|html-void-elements|hastscript|hast-.+)$/, "markdown: react-markdown/unified/hast to React"],
  [/^(react-dom|scheduler)$/, "React (react-dom/scheduler)"],
  [/^(app|lib)\//, "app code"],
];
const groupOf = label => GROUPS.find(([pattern]) => pattern.test(label))?.[1] ?? (label.startsWith("(") ? label : `other: ${label}`);
function buildAttributor(chunkDir) {
  const owners = new Map();
  const add = (literal, label) => { if (literal.length < 8 || /^[\s\d.,:;-]+$/.test(literal)) return; const current = owners.get(literal); if (current === undefined) owners.set(literal, label); else if (current !== label) owners.set(literal, null); };
  const scan = (text, label, jsx) => {
    for (const match of text.matchAll(/"([^"\\\n\r]{8,160})"|'([^'"\\\n\r]{8,160})'/g)) add(match[1] ?? match[2], label);
    if (jsx) for (const match of text.matchAll(/>([^<>{}\n\r"]{8,120})</g)) add(match[1].trim(), label);
  };
  const walk = (dir, accept, visit) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "api") walk(path, accept, visit); } else if (accept.test(entry.name) && !entry.name.endsWith(".d.ts") && statSync(path).size < 4e6) visit(path); } };
  const modules = join(root, "node_modules");
  // React ships development and server builds whose strings would claim unrelated code; only its production client builds count.
  const shipped = (name, path) => !/^(react-dom|scheduler)$/.test(name) || (/production/.test(path) && !/server|static|profiling|test-utils|unstable/.test(basename(path)));
  for (const name of readdirSync(modules)) if (PACKAGE.test(name)) walk(join(modules, name), /\.(c|m)?js$/, path => { if (shipped(name, path)) scan(readFileSync(path, "utf8"), name, false); });
  for (const dir of ["app", "lib"]) walk(join(root, dir), /\.tsx?$/, path => scan(readFileSync(path, "utf8"), relative(root, path).replaceAll("\\", "/"), path.endsWith(".tsx")));
  const chunks = new Map();
  const load = file => {
    if (chunks.has(file)) return chunks.get(file);
    const path = join(chunkDir, file);
    let entry = null;
    if (existsSync(path)) {
      const text = readFileSync(path, "utf8"), anchors = [], lineStarts = [0];
      for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
      const found = [];
      for (const match of text.matchAll(/"([^"\\\n\r]{8,160})"/g)) { const label = owners.get(match[1]); if (label && text.indexOf(match[0]) === match.index && text.indexOf(match[0], match.index + 1) === -1) found.push([match.index, label]); }
      // A stray shared literal ("multiple", "datetime-local") must not claim a region: a source needs 2 anchors here, React 10.
      const counts = new Map(); for (const [, label] of found) counts.set(label, (counts.get(label) ?? 0) + 1);
      for (const anchor of found) if (counts.get(anchor[1]) >= (/^(react-dom|scheduler)$/.test(anchor[1]) ? 10 : 2)) anchors.push(anchor);
      entry = { text, anchors, lineStarts };
    }
    chunks.set(file, entry);
    return entry;
  };
  const at = (url, offset) => {
    const file = basename(String(url || "").split("?")[0]);
    if (!/\/_next\/static\/chunks\//.test(url || "")) return { label: url ? `url:${new URL(url, "http://x").pathname}` : "(no url)", confident: false };
    const chunk = load(file);
    if (!chunk || !chunk.anchors.length || !(offset >= 0)) return { label: `chunk:${file}`, confident: false };
    let low = 0, high = chunk.anchors.length - 1, found = -1;
    while (low <= high) { const mid = (low + high) >> 1; if (chunk.anchors[mid][0] <= offset) { found = mid; low = mid + 1; } else high = mid - 1; }
    const before = found >= 0 ? chunk.anchors[found][1] : null, after = chunk.anchors[found + 1]?.[1] ?? null;
    return { label: before ?? after ?? `chunk:${file}`, confident: Boolean(before && before === after), snippet: chunk.text.slice(offset, offset + 90) };
  };
  return {
    at,
    frame: callFrame => { const chunk = /\/_next\/static\/chunks\//.test(callFrame.url) ? load(basename(callFrame.url.split("?")[0])) : null; return at(callFrame.url, chunk ? (chunk.lineStarts[callFrame.lineNumber] ?? 0) + callFrame.columnNumber : -1); },
    anchorCounts: () => Object.fromEntries([...chunks].filter(([, chunk]) => chunk).map(([file, chunk]) => [file, chunk.anchors.length])),
  };
}

/** Self and inclusive time per source label and group, and the hottest functions. */
function analyzeProfile(profile, attributor) {
  const byId = new Map(profile.nodes.map(node => [node.id, node])), parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const info = new Map();
  const describe = node => {
    if (info.has(node.id)) return info.get(node.id);
    const frame = node.callFrame;
    let result;
    if (!frame.url) result = { label: frame.functionName.startsWith("(") ? frame.functionName : `(native ${frame.functionName || "anonymous"})`, fn: frame.functionName, confident: true };
    else { const place = attributor.frame(frame); result = { ...place, fn: frame.functionName || "(anonymous)", key: `${place.label} :: ${frame.functionName || "(anonymous)"} @${basename(frame.url)}:${frame.lineNumber}:${frame.columnNumber}` }; }
    info.set(node.id, result);
    return result;
  };
  const self = new Map(), inclusive = new Map(), groupSelf = new Map(), groupInclusive = new Map(), functions = new Map();
  const bump = (map, key, value) => map.set(key, (map.get(key) ?? 0) + value);
  let busy = 0;
  profile.samples.forEach((id, index) => {
    const dt = (profile.timeDeltas[index + 1] ?? profile.timeDeltas[index] ?? 0) / 1000;
    const node = byId.get(id), own = describe(node);
    if (own.label === "(idle)" || own.label === "(root)") return;
    busy += dt;
    bump(self, own.label, dt); bump(groupSelf, groupOf(own.label), dt);
    if (own.key) { const current = functions.get(own.key) ?? { label: own.label, fn: own.fn, confident: own.confident, snippet: own.snippet, ms: 0 }; current.ms += dt; functions.set(own.key, current); }
    const labels = new Set(), groups = new Set();
    for (let cursor = id; cursor !== undefined; cursor = parent.get(cursor)) { const item = describe(byId.get(cursor)); if (item.label === "(root)") continue; labels.add(item.label); groups.add(groupOf(item.label)); }
    for (const label of labels) bump(inclusive, label, dt);
    for (const group of groups) bump(groupInclusive, group, dt);
  });
  const top = (map, count) => [...map].sort((a, b) => b[1] - a[1]).slice(0, count).map(([label, ms]) => ({ label, ms: round(ms), pct: round(ms / busy * 100) }));
  return { busyMs: round(busy), groupsSelf: top(groupSelf, 12), groupsInclusive: top(groupInclusive, 12), labelsSelf: top(self, 20), labelsInclusive: top(inclusive, 20),
    topFunctions: [...functions.values()].sort((a, b) => b.ms - a.ms).slice(0, 20).map(item => ({ ...item, ms: round(item.ms), snippet: item.snippet?.replace(/\s+/g, " ").slice(0, 90) })) };
}

/** LoAF scripts grouped by invoker and mapped source; the worst frames kept whole. */
function loafAttribution(entries, attributor) {
  const groups = new Map();
  for (const script of entries.flatMap(entry => entry.scripts)) {
    const place = attributor.at(script.sourceURL, script.sourceCharPosition);
    const key = `${script.invokerType}:${script.invoker} -> ${place.label}${script.sourceFunctionName ? ` (${script.sourceFunctionName})` : ""}`;
    const current = groups.get(key) ?? { key, count: 0, ms: 0, forcedLayoutMs: 0 };
    current.count += 1; current.ms += script.duration; current.forcedLayoutMs += script.forcedStyleAndLayoutDuration; groups.set(key, current);
  }
  const worst = [...entries].sort((a, b) => b.duration - a.duration).slice(0, 3).map(entry => ({
    at: round(entry.startTime), duration: round(entry.duration), blocking: round(entry.blockingDuration),
    styleLayout: round(entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : 0),
    after: entry.after,
    scripts: entry.scripts.sort((a, b) => b.duration - a.duration).slice(0, 4).map(script => ({ invoker: `${script.invokerType}:${script.invoker}`, source: attributor.at(script.sourceURL, script.sourceCharPosition).label, fn: script.sourceFunctionName, ms: round(script.duration), forcedLayoutMs: round(script.forcedStyleAndLayoutDuration) })),
  }));
  // Which response (if any) finished within 150 ms before each long frame: a poll whose setState re-renders the page.
  const after = new Map();
  for (const entry of entries) { const key = entry.after?.length ? entry.after.join(" + ") : "(no response just before)"; after.set(key, (after.get(key) ?? 0) + 1); }
  return { byScript: [...groups.values()].sort((a, b) => b.ms - a.ms).slice(0, 8).map(item => ({ ...item, ms: round(item.ms), forcedLayoutMs: round(item.forcedLayoutMs) })),
    precededBy: Object.fromEntries([...after].sort((a, b) => b[1] - a[1])), worst };
}

// --- the run -----------------------------------------------------------------------

const OUT = resolve(root, process.env.SPARK_PERF_OUT || "tests/.tmp/ui-scroll-perf/results.json");
const REPS = Math.max(1, Number(process.env.SPARK_PERF_REPS) || 3);
const SCROLL_PX = Number(process.env.SPARK_PERF_SCROLL_PX) || 15000, SCROLL_SPEED = Number(process.env.SPARK_PERF_SCROLL_SPEED) || 3000;
const PROFILE = process.env.SPARK_PERF_SKIP_PROFILE !== "1";
const PROMPTS = { tool: "Check the workspace files for this and report back.", table: "Summarize that as a short table.", stream: "Walk through that once more, step by step" };
const MARKERS = { tool: "Workspace review complete for the performance fixture.", table: "Summary table for the performance fixture." };
const STREAM_TEXT = streamedReply(), STREAM_CHUNK = 7, STREAM_EVERY_MS = 33;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const started = Date.now(), temp = tempWorkspace();
const step = text => console.log(`[${String(Math.round((Date.now() - started) / 1000)).padStart(3)}s] ${text}`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app;
const errors = [], output = dirname(OUT);
const textOf = content => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => part?.text ?? "").join(" ") : "";
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Perf fixture" }, finish_reason: "stop" }] }));
  const last = body.messages.filter(message => message.role !== "system").at(-1), asked = textOf(body.messages.filter(message => message.role === "user").at(-1)?.content);
  if (last?.role === "tool") return reply(response, { content: markdownReply(1001, MARKERS.tool).text });
  if (asked.includes(PROMPTS.tool)) return reply(response, { content: "Looking at the workspace first.", calls: [{ name: "list_files", args: {} }] });
  if (asked.includes(PROMPTS.table)) return reply(response, { content: markdownReply(1002, MARKERS.table).text });
  if (asked.includes(PROMPTS.stream)) {
    // ~30 chunks a second for ~14 s (~210 characters a second), like a local model writing a long answer.
    response.writeHead(200, { "content-type": "text/event-stream" });
    let offset = 0;
    const timer = setInterval(() => {
      if (offset >= STREAM_TEXT.length) {
        clearInterval(timer);
        response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: Math.round(STREAM_TEXT.length / 4) } })}\n\ndata: [DONE]\n\n`);
        return;
      }
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: STREAM_TEXT.slice(offset, offset + STREAM_CHUNK) } }] })}\n\n`);
      offset += STREAM_CHUNK;
    }, STREAM_EVERY_MS);
    response.on("close", () => clearInterval(timer));
    return;
  }
  return reply(response, { content: "Done." });
}, { metadata: true });

try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: BUILD, SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18095", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "131072", LLM_MAX_TOKENS: "4096" });
  delete env.ELECTRON_RUN_AS_NODE;
  // The long conversation is written before the app starts, through the app's own database functions.
  const seeded = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, fileURLToPath(import.meta.url), "--seed"], { cwd: root, env, encoding: "utf8", timeout: 120000 });
  const seedLine = seeded.stdout?.split(/\r?\n/).find(line => line.startsWith("SEED "));
  assert.ok(seedLine, `seeding failed: ${seeded.stderr || seeded.error}`);
  const seed = JSON.parse(seedLine.slice(5));
  console.log(`Seeded ${seed.turns} turns (${seed.toolTurns} with a tool call), ${seed.words} words, ${seed.codeBlocks} code blocks / ${seed.codeLines} code lines, ${Math.round(seed.chars / 1024)} KiB markdown.`);

  // Hidden window, never shown: show() is stubbed; GPU benchmarking is enabled for synthetic gestures (used only if they reach the scroller).
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.commandLine.appendSwitch('enable-gpu-benchmarking'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  step("Electron launched");
  const page = await appWindow(app); page.setDefaultTimeout(60000); page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  const shell = await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const basic = await electronApp.getGPUInfo("basic").catch(() => null);
    // Only renderer/driver strings, never hardware IDs or full adapter metadata.
    const gpuInfo = basic ? {
      devices: basic.gpuDevice?.map(device => ({ active: device.active, vendor: device.vendorString,
        renderer: device.deviceString, driverVendor: device.driverVendor, driverVersion: device.driverVersion })),
      glRenderer: basic.auxAttributes?.glRenderer, glVendor: basic.auxAttributes?.glVendor,
      glVersion: basic.auxAttributes?.glVersion, displayType: basic.auxAttributes?.displayType,
    } : null;
    return { visible: window.isVisible(), bounds: window.getContentBounds(), gpu: electronApp.getGPUFeatureStatus(), gpuInfo,
      architecture: process.arch, electron: process.versions.electron, chrome: process.versions.chrome };
  });
  const rafRate = () => page.evaluate(() => new Promise(done => { const seen = []; const tick = t => { seen.push(t); requestAnimationFrame(tick); }; requestAnimationFrame(tick); setTimeout(() => done({ frames: seen.length, visibility: document.visibilityState }), 1000); }));
  const rafWithoutCapturer = await rafRate();
  // A hidden window produces frames only on demand (a few a second), which starves rAF and delays wheel input by ~1 s.
  // A DevTools screencast that is never acknowledged attaches a capturer: frames flow at display rate, the window stays hidden,
  // and at most one tiny frame is ever encoded.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 1, maxWidth: 32, maxHeight: 32, everyNthFrame: 100000 });
  await sleep(500);
  const rafWithCapturer = await rafRate();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const menus = [];
  const menuClick = async (label, locator, target) => {
    await page.evaluate(target => {
      window.__menuClick = new Promise(resolve => {
        let started = 0, observer;
        const finish = value => { observer?.disconnect(); clearTimeout(timeout); document.removeEventListener("click", clicked, true); resolve(value); };
        const ready = () => {
          const node = target.selector ? document.querySelector(target.selector) : null;
          return target.theme ? document.documentElement.dataset.theme === target.theme : Boolean(node?.getClientRects().length);
        };
        const check = () => {
          if (!ready()) return;
          observer?.disconnect();
          const eventToDomMs = performance.now() - started;
          requestAnimationFrame(() => setTimeout(() => finish({ eventToDomMs, eventToAfterFrameMs: performance.now() - started }), 0));
        };
        const clicked = () => {
          started = performance.now(); observer = new MutationObserver(check);
          observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true }); check();
        };
        const timeout = setTimeout(() => finish({ error: "Menu did not become ready within 10 seconds." }), 10000);
        document.addEventListener("click", clicked, { once: true, capture: true });
      });
    }, target);
    const before = performance.now();
    await locator.click();
    const timing = await page.evaluate(() => window.__menuClick);
    assert.equal(timing.error, undefined, `${label}: ${timing.error}`);
    menus.push({ label, eventToDomMs: round(timing.eventToDomMs), eventToAfterFrameMs: round(timing.eventToAfterFrameMs),
      playwrightActionMs: round(performance.now() - before) });
  };
  const choose = async theme => {
    await menuClick("Open settings (data ready)", page.getByRole("button", { name: "Settings", exact: true }), { selector: ".sp-settings-body" });
    await menuClick("Open appearance", page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Appearance", exact: true }), { selector: '[role="group"][aria-label="Color theme"]' });
    await menuClick(`Select ${theme} theme`, page.getByRole("group", { name: "Color theme", exact: true }).getByRole("button", { name: theme, exact: true }), { theme: theme.toLowerCase() });
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme.toLowerCase());
    await menuClick("Close settings (chat visible)", page.getByRole("button", { name: "Close settings", exact: true }), { selector: ".sp-stream" });
    await page.locator(".sp-stream").waitFor();
    await toBottom();
  };
  const toBottom = async () => { await page.evaluate(() => { const node = document.querySelector(".sp-stream"); node.scrollTo({ top: node.scrollHeight, behavior: "instant" }); }); await sleep(800); };
  const idle = () => page.getByRole("button", { name: "Send message", exact: true }).waitFor({ timeout: 90000 });

  // Open the seeded chat, then add real turns: one through list_files (receipt with a step), one plain.
  step("Opening the seeded chat");
  const opening = Date.now();
  await page.locator(`[data-conversation-id="${seed.conversationId}"] .sp-rail-item`).click();
  await page.waitForFunction(count => document.querySelectorAll(".sp-stream .sp-turn").length >= count, seed.turns, { timeout: 60000, polling: 50 });
  const openMs = Date.now() - opening;
  await choose("Light");
  const ask = async (text, marker) => {
    await box.fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const keep = page.getByRole("button", { name: /^Continue with / });
    if (await keep.isVisible({ timeout: 1500 }).catch(() => false)) await keep.click();
    if (marker) await page.getByText(marker, { exact: false }).waitFor({ timeout: 90000 });
    await idle();
  };
  step("Seeded chat rendered; adding live turns");
  await ask(PROMPTS.tool, MARKERS.tool);
  step("Live tool turn done");
  await ask(PROMPTS.table, MARKERS.table);
  step("Live table turn done");
  await toBottom();

  // Measurement plumbing inside the page: observers record always, begin/end cut a window.
  await page.evaluate(() => {
    const P = window.__perf = { on: false, t0: 0, frames: [], loaf: [], longtasks: [], events: [], resources: [], samples: [], wheels: [], keys: [], marks: [] };
    const keep = (list, item) => { list.push(item); if (list.length > 20000) list.shift(); };
    const script = s => ({ invoker: s.invoker, invokerType: s.invokerType, sourceURL: s.sourceURL, sourceFunctionName: s.sourceFunctionName, sourceCharPosition: s.sourceCharPosition, duration: s.duration, startTime: s.startTime, forcedStyleAndLayoutDuration: s.forcedStyleAndLayoutDuration, pauseDuration: s.pauseDuration });
    const observe = (type, record, extra = {}) => { try { new PerformanceObserver(list => { for (const entry of list.getEntries()) record(entry); }).observe({ type, buffered: false, ...extra }); return true; } catch { return false; } };
    P.support = {
      loaf: observe("long-animation-frame", e => keep(P.loaf, { startTime: e.startTime, duration: e.duration, blockingDuration: e.blockingDuration, renderStart: e.renderStart, styleAndLayoutStart: e.styleAndLayoutStart, firstUIEventTimestamp: e.firstUIEventTimestamp, scripts: e.scripts.map(script) })),
      longtask: observe("longtask", e => keep(P.longtasks, { startTime: e.startTime, duration: e.duration })),
      event: observe("event", e => keep(P.events, { name: e.name, startTime: e.startTime, duration: e.duration, processingStart: e.processingStart, processingEnd: e.processingEnd, interactionId: e.interactionId }), { durationThreshold: 16 }),
      resource: observe("resource", e => keep(P.resources, { path: new URL(e.name, location.href).pathname, startTime: e.startTime, responseEnd: e.responseEnd })),
      gpuBenchmarking: typeof chrome !== "undefined" && typeof chrome.gpuBenchmarking?.smoothScrollBy === "function",
    };
    const stream = () => document.querySelector(".sp-stream");
    document.addEventListener("wheel", () => keep(P.wheels, performance.now()), { capture: true, passive: true });
    document.addEventListener("keydown", event => {
      const t = event.timeStamp, key = { key: event.key, toFrame: null, toPaint: null };
      keep(P.keys, key);
      requestAnimationFrame(() => { key.toFrame = performance.now() - t; setTimeout(() => { key.toPaint = performance.now() - t; }, 0); });
    }, true);
    const frame = t => { if (!P.on) return; keep(P.frames, t); requestAnimationFrame(frame); };
    P.mark = name => P.marks.push({ name, t: performance.now() });
    P.begin = () => {
      P.on = true; P.t0 = performance.now();
      for (const list of ["frames", "samples", "keys", "marks"]) P[list] = [];
      requestAnimationFrame(frame);
      P.sampler = setInterval(() => { const node = stream(); if (node) keep(P.samples, { t: performance.now(), top: node.scrollTop, height: node.scrollHeight, client: node.clientHeight }); }, 100);
    };
    P.end = async () => {
      P.on = false; clearInterval(P.sampler);
      const t1 = performance.now();
      await new Promise(done => setTimeout(done, 500));
      const inside = entry => entry.startTime >= P.t0 && entry.startTime <= t1;
      return { t0: P.t0, t1, visibility: document.visibilityState, frames: P.frames, samples: P.samples, keys: P.keys, marks: P.marks,
        wheels: P.wheels.filter(t => t >= P.t0 && t <= t1), loaf: P.loaf.filter(inside), longtasks: P.longtasks.filter(inside), events: P.events.filter(inside), resources: P.resources.filter(entry => entry.responseEnd >= P.t0 - 200 && entry.startTime <= t1) };
    };
  });
  const environment = await page.evaluate(() => {
    return { visibilityState: document.visibilityState, hidden: document.hidden, hasFocus: document.hasFocus(), devicePixelRatio, innerWidth, innerHeight, screen: { width: screen.width, height: screen.height },
      support: window.__perf.support, userAgent: navigator.userAgent };
  });
  const fixture = await page.evaluate(() => {
    const node = document.querySelector(".sp-stream");
    return { turns: node.querySelectorAll(".sp-turn").length, streamNodes: node.getElementsByTagName("*").length, documentNodes: document.getElementsByTagName("*").length,
      scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, codeBlocks: node.querySelectorAll("pre code").length, highlightSpans: node.querySelectorAll("[class*='hljs-']").length,
      tables: node.querySelectorAll("table").length, receipts: node.querySelectorAll(".sp-receipt").length, receiptSteps: node.querySelectorAll(".sp-run-steps li").length,
      markdownChars: [...node.querySelectorAll(".sp-reply")].reduce((total, reply) => total + reply.textContent.length, 0) };
  });
  await capture("fixture-light.png");
  console.log(`Fixture: ${fixture.turns} turns, ${fixture.streamNodes} nodes in .sp-stream, scrollHeight ${fixture.scrollHeight}px; visibility ${environment.visibilityState}, rAF ${rafWithoutCapturer.frames}/s hidden, ${rafWithCapturer.frames}/s with capturer, DPR ${environment.devicePixelRatio}.`);

  // Wheel input: compositor-driven synthetic gestures when they reach the scroller, otherwise 100-px CDP wheel notches
  // (real input path: browser -> compositor thread -> scroller) paced at SCROLL_SPEED and not awaited one by one, so a
  // busy page does not slow the "hand" down; Chromium queues and coalesces them as it does OS wheel events.
  const WHEEL = `CDP Input.dispatchMouseEvent mouseWheel, 100 px notches paced at ${SCROLL_SPEED} px/s`;
  let wheelMethod = environment.support.gpuBenchmarking ? "gpuBenchmarking.smoothScrollBy(MOUSE_INPUT)" : WHEEL;
  const gesture = async (direction, distance, speed = SCROLL_SPEED) => {
    const area = await page.locator(".sp-stream").boundingBox(), x = Math.round(area.x + area.width / 2), y = Math.round(area.y + area.height / 2);
    if (wheelMethod.startsWith("gpu")) {
      return page.evaluate(({ direction, distance, speed, x, y }) => new Promise(done => {
        const bench = chrome.gpuBenchmarking, guard = setTimeout(() => done("timeout"), distance / speed * 1000 + 2500);
        const queued = bench.smoothScrollBy(distance, () => { clearTimeout(guard); done("done"); }, x, y, bench.MOUSE_INPUT, direction, speed);
        if (queued === false) { clearTimeout(guard); done("rejected"); }
      }), { direction, distance, speed, x, y });
    }
    await page.mouse.move(x, y);
    const begun = Date.now(), notches = Math.ceil(distance / 100), acks = [];
    for (let sent = 0; sent < notches;) {
      const due = Math.min(notches, Math.floor((Date.now() - begun) * speed / 100000) + 1);
      for (; sent < due; sent += 1) acks.push(cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: direction === "up" ? -100 : 100 }).catch(() => {}));
      await sleep(8);
    }
    const sentMs = Date.now() - begun;
    await Promise.race([Promise.all(acks), sleep(30000)]);
    return { notches, sentMs, drainedMs: Date.now() - begun };
  };
  const scrollTop = () => page.evaluate(() => document.querySelector(".sp-stream").scrollTop);
  if (wheelMethod.startsWith("gpu")) {
    // Calibrate: a gesture that does not move the stream (hidden window) falls back to CDP wheel events.
    const before = await scrollTop(), result = await gesture("up", 400, 2000); await sleep(300);
    if (result !== "done" || before - await scrollTop() < 200) wheelMethod = `${WHEEL} (gpuBenchmarking gesture ${result} but moved the stream ${before - await scrollTop()} px)`;
    await toBottom();
  }

  /** Whether .sp-stream scrolls on the compositor: its layers, their compositing reasons and main-thread scroll rects. */
  const scrollerLayers = async () => {
    try {
      const { root: documentNode } = await cdp.send("DOM.getDocument", { depth: 0 });
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: documentNode.nodeId, selector: ".sp-stream" });
      const { node } = await cdp.send("DOM.describeNode", { nodeId });
      const changed = new Promise(done => cdp.once("LayerTree.layerTreeDidChange", event => done(event.layers ?? [])));
      await cdp.send("LayerTree.enable");
      const layers = await Promise.race([changed, sleep(5000).then(() => [])]);
      const own = layers.filter(layer => layer.backendNodeId === node.backendNodeId);
      const described = [];
      for (const layer of own) { const reasons = await cdp.send("LayerTree.compositingReasons", { layerId: layer.layerId }).catch(() => ({})); described.push({ width: layer.width, height: layer.height, drawsContent: layer.drawsContent, reasons: reasons.compositingReasonIds ?? reasons.compositingReasons ?? [], scrollRects: (layer.scrollRects ?? []).map(rect => rect.type) }); }
      await cdp.send("LayerTree.disable");
      return { totalLayers: layers.length, streamLayers: described, repaintsOnScroll: layers.some(layer => (layer.scrollRects ?? []).some(rect => rect.type === "RepaintsOnScroll")) };
    } catch (error) { return { error: String(error.message || error) }; }
  };
  await cdp.send("DOM.enable");
  const scroller = { light: await scrollerLayers() };
  const attributor = buildAttributor(existsSync(join(root, BUILD, "standalone", BUILD, "static", "chunks")) ? join(root, BUILD, "standalone", BUILD, "static", "chunks") : join(root, BUILD, "static", "chunks"));
  const measure = async (body, profile = false) => {
    if (profile) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 250 }); await cdp.send("Profiler.start"); }
    await page.evaluate(() => window.__perf.begin());
    const extra = await body();
    const raw = await page.evaluate(() => window.__perf.end());
    const cpu = profile ? (await cdp.send("Profiler.stop")).profile : null;
    if (profile) await cdp.send("Profiler.disable");
    // Which network responses finished just before each long frame: poll-driven renders show up here.
    for (const entry of raw.loaf) entry.after = [...new Set(raw.resources.filter(resource => resource.responseEnd <= entry.startTime + entry.duration && resource.responseEnd >= entry.startTime - 150).map(resource => resource.path.replace(/\/[0-9a-z]{10,}$/i, "/:id")))];
    return { raw, extra, cpu };
  };
  const common = ({ raw }) => ({ durationMs: round(raw.t1 - raw.t0), visibility: raw.visibility, raf: frameStats(raw.frames), loaf: loafStats(raw.loaf), longtasks: longtaskStats(raw.longtasks) });
  const results = {};
  /** REPS measured runs (medians), then one more under the CPU profiler for attribution; `before` runs outside the measured window. */
  const scenario = async (name, { before = toBottom, run, detail = () => ({}) }) => {
    const reps = [], loaf = [];
    for (let rep = 0; rep < REPS; rep += 1) { step(`${name} rep ${rep + 1}/${REPS}`); await before(); const measured = await measure(() => run(rep)); reps.push({ ...common(measured), ...detail(measured) }); loaf.push(...measured.raw.loaf); }
    const result = results[name] = { median: medianShape(reps), reps, loafAttribution: loafAttribution(loaf, attributor) };
    if (PROFILE) { step(`${name} profiled pass`); await before(); const measured = await measure(() => run(REPS), true); result.profiled = { ...common(measured), ...detail(measured) }; result.cpu = analyzeProfile(measured.cpu, attributor); }
    const m = result.median;
    console.log(`${name.padEnd(19)} rAF p50/p95/max ${m.raf.p50}/${m.raf.p95}/${m.raf.max} ms, >33ms ${m.raf.over33}, >50ms ${m.raf.over50}, dropped ${m.raf.dropped} | LoAF ${m.loaf.count} max ${m.loaf.max} ms, blocking ${m.loaf.blockingTotal} ms | long tasks ${m.longtasks.count}${result.cpu ? ` | CPU inclusive: ${result.cpu.groupsInclusive.slice(0, 4).map(item => `${item.label} ${item.pct}%`).join("; ")}` : ""}`);
    if (m.eventTiming) console.log(`${"".padEnd(19)} keystroke Event Timing p50/p95/max ${m.eventTiming.p50}/${m.eventTiming.p95}/${m.eventTiming.max} ms (${m.eventTiming.reportedOver16}/${m.keystrokes} over 16 ms), keydown->next frame p50/p95 ${m.keydownToNextFrame.p50}/${m.keydownToNextFrame.p95} ms`);
    if (m.scrolledUp) console.log(`${"".padEnd(19)} pinned: ${m.pinned.atBottomShare} of samples at bottom, rAF p50 ${m.pinned.raf.p50} ms | scrolled up: ${m.scrolledUp.snapBacks} snap-backs, held ${m.scrolledUp.endGapFromBottom} px above bottom | back at bottom: following ${m.afterAnswer.atBottom} (gap ${m.afterAnswer.gap} px after the answer)`);
    return result;
  };

  // A/B: from the bottom, up SCROLL_PX and back down at a realistic wheel speed.
  const scroll = {
    run: async () => {
      const distance = Math.min(SCROLL_PX, await scrollTop()), start = await scrollTop();
      const up = await gesture("up", distance); await sleep(400);
      const reached = await scrollTop();
      const down = await gesture("down", distance); await sleep(400);
      return { distance, movedUp: start - reached, movedDown: await scrollTop() - reached, gestures: [up, down] };
    },
    detail: ({ extra }) => ({ scrolled: extra }),
  };
  await scenario("A idle-scroll-light", scroll);
  // C: nothing touched for 12 s; every long frame here is poll- or timer-driven.
  await scenario("C idle-no-input", { run: () => sleep(12000) });
  // D: 30 characters typed into the composer at ~10 keys a second.
  const TYPED = "Please check the parser again ";
  await scenario("D typing", {
    before: async () => { await box.fill(""); await toBottom(); await box.click(); await sleep(500); },
    run: async () => { await page.keyboard.type(TYPED, { delay: 100 }); await sleep(400); },
    detail: ({ raw }) => {
      const byInteraction = new Map();
      for (const entry of raw.events.filter(entry => entry.interactionId > 0 && /^key/.test(entry.name))) byInteraction.set(entry.interactionId, Math.max(byInteraction.get(entry.interactionId) ?? 0, entry.duration));
      // Event Timing only reports events of 16 ms or more; unreported keystrokes count as 16 (an upper bound).
      const reported = [...byInteraction.values()], padded = [...reported, ...Array(Math.max(0, TYPED.length - reported.length)).fill(16)];
      const input = raw.events.filter(entry => entry.name === "input").map(entry => entry.duration);
      const toFrame = raw.keys.map(key => key.toFrame).filter(Number.isFinite), toPaint = raw.keys.map(key => key.toPaint).filter(Number.isFinite);
      return { keystrokes: raw.keys.length, eventTiming: { reportedOver16: reported.length, p50: round(percentile(padded, 50)), p95: round(percentile(padded, 95)), max: round(Math.max(0, ...reported)), inputEventMax: round(Math.max(0, ...input)) },
        keydownToNextFrame: { p50: round(percentile(toFrame, 50)), p95: round(percentile(toFrame, 95)), max: round(Math.max(0, ...toFrame)) },
        keydownToAfterFrame: { p50: round(percentile(toPaint, 50)), p95: round(percentile(toPaint, 95)), max: round(Math.max(0, ...toPaint)) } };
    },
  });
  await box.fill(""); await sleep(300);
  await choose("Dark");
  await capture("fixture-dark.png");
  scroller.dark = await scrollerLayers();
  await scenario("B idle-scroll-dark", scroll);
  await choose("Light");

  // E: a slow streamed answer; pinned for 3 s, wheel up ~1500 px and hold still 3 s (snap-backs?), then back to the bottom (following resumes?).
  let streamRep = 0;
  await scenario("E streaming", {
    before: async () => {
      await idle(); await toBottom();
      streamRep += 1;
      await box.fill(`${PROMPTS.stream} (pass ${streamRep}).`);
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      await page.waitForFunction(() => (document.querySelector(".sp-reply.streaming")?.textContent.length ?? 0) > 40, null, { timeout: 60000 });
    },
    run: async () => {
      const mark = name => page.evaluate(value => window.__perf.mark(value), name);
      await mark("pinned"); await sleep(3000);
      await mark("wheelUp"); const up = await gesture("up", 1500);
      await mark("still"); await sleep(3000);
      await mark("wheelDown");
      const gap = await page.evaluate(() => { const node = document.querySelector(".sp-stream"); return node.scrollHeight - node.clientHeight - node.scrollTop; });
      const down = await gesture("down", Math.max(200, Math.round(gap) + 200));
      await mark("follow"); await sleep(1500);
      const streaming = await page.evaluate(() => Boolean(document.querySelector(".sp-reply.streaming")));
      await mark("end");
      // The decisive check: once the answer has finished and the page settled, a view that follows sits at the bottom.
      const grown = await page.evaluate(() => document.querySelector(".sp-stream").scrollHeight);
      await idle(); await sleep(1000);
      const final = await page.evaluate(() => { const node = document.querySelector(".sp-stream"); return { gap: node.scrollHeight - node.clientHeight - node.scrollTop, height: node.scrollHeight }; });
      return { gestures: [up, down], streamingAtEnd: streaming, finalGap: final.gap, grewAfterFollowPx: final.height - grown };
    },
    detail: ({ raw, extra }) => {
      const at = name => raw.marks.find(mark => mark.name === name)?.t ?? raw.t1;
      const span = (from, to) => [at(from), at(to)];
      const samples = ([from, to]) => raw.samples.filter(sample => sample.t >= from && sample.t <= to);
      const gap = sample => sample.height - sample.client - sample.top;
      const loafIn = ([from, to]) => loafStats(raw.loaf.filter(entry => entry.startTime >= from && entry.startTime <= to));
      const phases = { pinned: span("pinned", "wheelUp"), scrolledUp: span("wheelUp", "wheelDown"), follow: span("follow", "end") };
      const pinned = samples(phases.pinned), up = samples(phases.scrolledUp), follow = samples(phases.follow);
      // A snap-back: the view jumps down by more than 200 px between two 100-ms samples while the reader scrolls up or holds still.
      const snaps = up.slice(1).filter((sample, index) => sample.top - up[index].top > 200);
      return {
        pinned: { samples: pinned.length, atBottomShare: round(pinned.filter(sample => gap(sample) < 60).length / Math.max(1, pinned.length)), maxGapFromBottom: round(Math.max(0, ...pinned.map(gap))), loaf: loafIn(phases.pinned), raf: frameStats(raw.frames, phases.pinned) },
        scrolledUp: { snapBacks: snaps.length, snapBackPx: round(sum(snaps.map((sample, index) => sample.top - (up[up.indexOf(sample) - 1]?.top ?? sample.top)))), maxGapFromBottom: round(Math.max(0, ...up.map(gap))), endGapFromBottom: round(up.length ? gap(up.at(-1)) : null), loaf: loafIn(phases.scrolledUp), raf: frameStats(raw.frames, phases.scrolledUp) },
        // Following resumed: the stream kept growing during the last 1.5 s and the view stayed within 60 px of the bottom (null when the answer had already ended).
        follow: { resumed: extra.streamingAtEnd ? follow.length > 3 && follow.slice(-4).every(sample => gap(sample) < 60) && follow.at(-1).height > follow[0].height : null, endGap: round(follow.length ? gap(follow.at(-1)) : null), grewPx: round(follow.length ? follow.at(-1).height - follow[0].height : null), loaf: loafIn(phases.follow) },
        afterAnswer: { gap: round(extra.finalGap), grewPx: round(extra.grewAfterFollowPx), atBottom: extra.finalGap < 60 },
        streamingAtEnd: extra.streamingAtEnd, gestures: extra.gestures,
      };
    },
  });
  await idle();

  const summary = Object.fromEntries(Object.entries(results).map(([name, result]) => [name, result.median]));
  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const buildId = existsSync(join(root, BUILD, "BUILD_ID")) ? readFileSync(join(root, BUILD, "BUILD_ID"), "utf8").trim() : null;
  const report = { created: new Date().toISOString(), build: { dir: BUILD, buildId, commit }, runSeconds: Math.round((Date.now() - started) / 1000), reps: REPS,
    settings: { scrollPx: SCROLL_PX, scrollSpeed: SCROLL_SPEED, wheelMethod, stream: { chars: STREAM_TEXT.length, chunkChars: STREAM_CHUNK, everyMs: STREAM_EVERY_MS }, typed: TYPED.length },
    environment: { ...environment, rafWithoutCapturer, rafWithCapturer, window: shell, scroller }, fixture: { seeded: seed, rendered: fixture, openSeededChatMs: openMs }, menus, summary, scenarios: results,
    attributionAnchors: attributor.anchorCounts(), errors };
  writeFileSync(OUT, JSON.stringify(report, null, 2));
  assert.deepEqual(errors, [], "no page errors during the run");
  console.log(`Scroll perf harness passed in ${report.runSeconds}s (${wheelMethod}); results in ${relative(root, OUT)}.`);
} finally {
  await app?.close().catch(() => {});
  await provider.close?.();
  temp.cleanup();
}
