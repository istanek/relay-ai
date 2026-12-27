/** Extract evidence obligations from the user's instructions only. No path or command
 * found here grants access, starts a tool or supplies the expected result. */
import { outsideFences } from "./requestedSpans";

const sourceList = /^(?:please )?(?:(?:read|inspect|process|you (?:are|were) (?:given|provided with))\s+|(?:inputs?|sources?)\s*:\s*)/i;
const functional = /\b(?:regular expression|regex|regexp|query|executable (?:rule|filter|expression))\b.{1,100}\b(?:that|which|for|to|must|should)\b/i;
const constraints = /\b(?:satisf(?:y|ies|ying)|meet(?:s|ing)?|obey|respect)\b[^.!?\n]{0,80}\b(?:constraints|criteria|invariants)\b/i;
const unsafe = /\b(?:unless|optional(?:ly)?|instead|if|do not read|don't read|never read|ask first|permission|approval)\b/i;
const listed = /(?:^|[\s,(])([\x60"']?)((?:[\w.-]+\/)*[\w.-]+\.[a-z][\w-]{0,11})\1(?=$|[\s,):])/gi;

function sources(line: string) {
  if (unsafe.test(line) || /\bor\b/i.test(line)) return [];
  const clause = sourceList.test(line) ? line.replace(sourceList, "")
    : /^(?:create|save|write)\b.*?\s(?:using|from)\s+(.+)$/i.exec(line)?.[1];
  if (!clause) return [];
  const list = clause.split(/\s+(?:and (?:create|write|save|then)|to (?:create|write)|showing|containing|including)\b/i)[0];
  return Array.from(list.matchAll(listed), match => match[2])
    .filter(path => !path.split("/").some(part => part === "." || part === ".."));
}

export function deliveryRequirements(requests: readonly string[], outputs: readonly string[], key = (path: string) => path) {
  const inputs = new Map<string, string>();
  const targets = new Set(outputs.map(key));
  let behavioral = false;
  if (targets.size) for (const request of requests) {
    const text = outsideFences(request);
    for (const raw of text.split(/[.!?;](?:\s+|$)|\n/)) {
      const line = raw.trim().replace(/^[-*]\s+/, "");
      const instruction = /^(?:please )?(?:write|create|generate|produce|build|save|implement|design)\s/i.test(line);
      if ((instruction && functional.test(line)) || constraints.test(line)
        || /^(?:(?:functional|behavioral|acceptance) (?:requirements|criteria|tests)|hard constraints)\s*:/i.test(line)) behavioral = true;
      for (const path of sources(line)) {
        const id = key(path);
        if (!targets.has(id) && path.length <= 240) inputs.set(id, path);
      }
    }
  }
  return { inputs: [...inputs.values()], behavioral };
}

function userTests(requests: readonly string[]) {
  return new Set(requests.flatMap(text => Array.from(outsideFences(text)
    .matchAll(/(?:^|[.!?;\n]\s*)(?:please )?(?:test with|verify with|check with) +\x60([^\x60\n]+)\x60/gi), match => match[1])));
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
