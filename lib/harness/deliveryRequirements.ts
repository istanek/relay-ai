/** Extract evidence obligations from the user's instructions only. No path or command
 * found here grants access, starts a tool or supplies the expected result. */
import { czechConstraints, czechDirective, czechRequest, czechTests } from "./czech";
import type { CheckSpec } from "./checks";
import { comparisonCommand } from "./inputUse";
import { asksForComparison } from "./requestedOutputs";
import { outsideFences } from "./requestedSpans";

const sourceList = /^(?:please )?(?:(?:read|inspect|process|you (?:are|were) (?:given|provided with))\s+|(?:inputs?|sources?)\s*:\s*)/i;
const functional = /\b(?:regular expression|regex|regexp|query|executable (?:rule|filter|expression))\b.{1,100}\b(?:that|which|for|to|must|should)\b/i;
const constraints = /\b(?:satisf(?:y|ies|ying)|meet(?:s|ing)?|obey|respect)\b[^.!?\n]{0,80}\b(?:constraints|criteria|invariants)\b/i;
const unsafe = /\b(?:unless|optional(?:ly)?|instead|if|do not read|don't read|never read|ask first|permission|approval)\b/i;
const listed = /(?:^|[\s,(])([\x60"']?)((?:[\w.-]+\/)*[\w.-]+\.[a-z][\w-]{0,11})\1(?=$|[\s,):])/gi;

/** Endings of files people name as a source. "Three.js", "Node.js" or "docs.python.org" look like files and are none. */
const sourceKinds = new Set(("csv tsv txt md markdown json jsonl ndjson geojson xml yaml yml toml ini cfg conf log sql db sqlite sqlite3 parquet avro dat "
  + "xls xlsx xlsm xlsb ods doc docx odt rtf pdf ppt pptx odp htm html ipynb eml ics png jpg jpeg gif webp bmp svg tif tiff zip gz tar").split(" "));

/** Only an unambiguous list at the start of the user request can justify a direct tool retry. */
export function directInputs(request: string) {
  const clause = /^(?:please )?read ([^\n]{1,512}?)\.(?=\s|$)/i.exec(request)?.[1];
  if (!clause) return;
  const paths = clause.split(/,\s*(?:and\s+)?|\s+and\s+/i);
  if (paths.length <= 8 && paths.every(path => /^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+$/.test(path))) return paths;
}

function sources(line: string, exists?: (path: string) => boolean) {
  if (unsafe.test(line) || /\bor\b/i.test(line)) return [];
  const clause = sourceList.test(line) ? line.replace(sourceList, "")
    : /^(?:create|save|write)\b.*?\s(?:using|from)\s+(.+)$/i.exec(line)?.[1];
  if (!clause) return [];
  const list = clause.split(/\s+(?:and (?:create|write|save|then)|to (?:create|write)|showing|containing|including)\b/i)[0];
  return Array.from(list.matchAll(listed)).filter(([, quote, path]) => isSource(path, Boolean(quote), exists)).map(match => match[2]);
}

function isSource(path: string, quoted: boolean, exists?: (path: string) => boolean) {
  return !path.split("/").some(part => part === "." || part === "..")
    && (!exists || quoted || path.includes("/") || sourceKinds.has(path.split(".").at(-1)!.toLowerCase()) || exists(path));
}

const czechSources = (paths: string[], exists?: (path: string) => boolean) => paths
  .map(path => ({ path: path.replaceAll("\x60", "").replaceAll("\\", "/").replace(/^\.\//, ""), quoted: path.startsWith("\x60") }))
  .filter(({ path, quoted }) => isSource(path, quoted, exists)).map(({ path }) => path);

/** exists: whether a file stands at a workspace path. With it, a bare dotted word that is no file there and has no
 * file's ending is taken for the name of a library, a version or a site, which nobody can read as an input. */
export function deliveryRequirements(requests: readonly string[], outputs: readonly string[], key = (path: string) => path,
  exists?: (path: string) => boolean) {
  const inputs = new Map<string, string>();
  const targets = new Set(outputs.map(key));
  let behavioral = false;
  if (targets.size) for (const request of requests) {
    const text = outsideFences(request), czech = czechRequest(text);
    for (const raw of text.split(/[.!?;](?:\s+|$)|\n/)) {
      const line = raw.trim().replace(/^[-*]\s+/, "");
      const instruction = /^(?:please )?(?:write|create|generate|produce|build|save|implement|design)\s/i.test(line);
      const directive = czechDirective(line, czech);
      if ((instruction && functional.test(line)) || constraints.test(line) || directive?.functional || czechConstraints(line)
        || /^(?:(?:functional|behavioral|acceptance) (?:requirements|criteria|tests)|hard constraints)\s*:/i.test(line)) behavioral = true;
      for (const path of directive ? czechSources(directive.sources, exists) : sources(line, exists)) {
        const id = key(path);
        if (!targets.has(id) && path.length <= 240) inputs.set(id, path);
      }
    }
  }
  const comparison = targets.size > 0 && requests.some(request => asksForComparison(request, inputs.size > 0 && !behavioral));
  return { inputs: [...inputs.values()], behavioral, comparison };
}

function userTests(requests: readonly string[]) {
  return new Set(requests.map(outsideFences).flatMap(text => [...czechTests(text), ...Array.from(text
    .matchAll(/(?:^|[.!?;\n]\s*)(?:please )?(?:test with|verify with|check with) +\x60([^\x60\n]+)\x60/gi), match => match[1])]));
}

export function hasUserTest(requests: readonly string[]) {
  return userTests(requests).size > 0;
}

/** A self-authored string or a successful write cannot establish behavior. Only
 * count a current runtime check for this artifact. A command must be the exact
 * test named by the user, never an arbitrary successful command from the model. */
export function behavioralEvidence(requests: readonly string[], target: string,
  checks: readonly { kind: string; target: string; exitCode?: number }[], key = (path: string) => path) {
  const tests = userTests(requests);
  return checks.some(check => {
    if (check.kind === "browser") return key(check.target) === key(target);
    if (check.kind !== "command" || check.exitCode || !tests.has(check.target)) return false;
    return check.target.split(/\s+/).some(arg => key(arg.replace(/^["']|["']$/g, "").replace(/^\.\//, "")) === key(target));
  });
}

/** Output checks never establish coverage of an input, even when the file existed already. */
export function comparisonSources(inputs: readonly string[], outputs: readonly string[], checks: readonly CheckSpec[],
  key: (path: string) => string) {
  const sources = new Set(checks.filter(check => check.kind === "source_read" || check.kind === "file_unchanged")
    .map(check => key(check.target)));
  for (const output of outputs) sources.delete(key(output));
  const missing = inputs.filter(input => !sources.has(key(input)));
  return { sources, missing };
}

/** The same evidence has to be planned before a write and demonstrated after it.
 * The caller supplies active checks for planning or passing checks and a byte comparison for verification. */
export function comparisonCoverage(requests: readonly string[], inputs: readonly string[], outputs: readonly string[],
  checks: readonly CheckSpec[], key: (path: string) => string) {
  const { sources, missing } = comparisonSources(inputs, outputs, checks, key);
  const supplied = hasUserTest(requests);
  const commands = checks.filter(check => check.kind === "command" && !check.exitCode);
  function covers(path: string, planned: (check: CheckSpec & { id?: string }) => boolean) {
    if (!sources.size || missing.length) return;
    if (supplied) return behavioralEvidence(requests, path, commands, key) ? "user" : undefined;
    const target = key(path);
    // A passing command compares the actual delivery with its sources. A check of
    // the output alone must already have been in the plan at the first proposal.
    if (commands.some(check => comparisonCommand(check.target, target, sources))) return "agent";
    for (const check of checks) {
      if (key(check.target) !== target) continue;
      if (check.kind === "browser" && planned(check)) return "user";
      if (check.kind === "file_contains" && check.expected?.trim() && planned(check)) return "agent";
    }
  }
  return { missing, sources, covers };
}
