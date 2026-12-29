/**
 * A deliberately small subset of user instructions with literal workspace outputs.
 * Paths elsewhere (including spans in examples, input lists and plans) are not obligations.
 * Ambiguous requests remain for semantic review. These names never authorize an action.
 */
import { czechCondition, czechDirective, czechRequest } from "./czech";
import { outsideFences } from "./requestedSpans";

const lead = /^(?:(?:please|pros[ií]m|also|tak[eé]|je[sš]t[eě])[, ]+)*/iu;
const create = /^(?:create|write|generate|produce|save|export|outputs?|deliverables|v[yý]stupy?)(?:[ :]+|$)/iu;
const qualifier = /^(?:(?:the|a|these|following|new|two|both|files?|named|called|to|as|into|oba|dva|nov[éeýy]|soubory?|do|jako)[ :]+)*/iu;
const cancel = new RegExp("^(?:skip|omit|drop|ignore|do not (?:create|write)|don't (?:create|write)"
  + "|(?:vynech|p[řr]esko[čc]|nevytv[aá][řr]ej|nepi[šs]|neukl[aá]dej)(?:te)?) +", "iu");
const conditional = /(?:^|[^\p{L}])(?:if|unless|optional(?:ly)?|or|instead|example|pokud|jestli|nebo|voliteln[eě]|nap[řr][íi]klad|p[řr][íi]padn[eě])(?:[^\p{L}]|$)/iu;
const pathStart = /^(?:([`"'])([\p{L}\p{N}_. /\\-]+)\1|([\p{L}\p{N}_./\\-]+))(?=$|[ ,:])/u;
const input = / (?:from|using|based on|with data from|podle|ze?|pomoc[ií]) /iu;

/** Request evidence for an explicit source comparison, or a direct instruction to
 * verify a deliverable derived from named inputs. Examples and conditions are not orders. */
export function asksForComparison(request: string, hasInputs = false) {
  return outsideFences(request).split(/[.!?;](?:\s+|$)|\n/u).some(part => {
    const line = part.trim().replace(lead, "");
    if (conditional.test(line)) return false;
    if (/^(?:verify|validate|check|compare|cross-check|reconcile)\b/i.test(line)
      && /\b(?:against|with|to) (?:the |their |original |provided )*(?:inputs?|sources?)\b/i.test(line)) return true;
    const directive = line.replace(/ before (?:reporting|finishing)\b.*$/i, "");
    return hasInputs && /^(?:verify|validate|check)(?: (?:the |your )?(?:work|results?|outputs?|files?|deliverables?|it|them))?$/i.test(directive);
  });
}

/** Destination-last imperatives name the output after a description, never an arbitrary path in prose. */
function destinationFirst(instruction: string) {
  const action = instruction.replace(/^follow (?:the |its )?instructions to /i, "");
  const match = /^(?:write|save|export|restore) ((?:[\w-]+ ){1,6})(?:to|as|into|in) (.+)$/i.exec(action);
  if (!match || /\b(?:not|never|instead|without|avoid|except)\b/i.test(action)) return instruction;
  const noun = /\b(?:configuration|config|original|report|result|output|document|data|file|it|query|expression|regex|pattern|solution) $/i;
  return noun.test(match[1]) && literalPath(match[2]) ? "create " + match[2] : instruction;
}

function literalPath(text: string) {
  const match = pathStart.exec(text);
  const path = (match?.[2] ?? match?.[3] ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
  if (path.length > 240 || !/[^/. ]\.[a-z][a-z0-9]{0,11}$/i.test(path)) return;
  if (path.split("/").some(part => !part || part === "." || part === ".." || part.trim() !== part)) return;
  return path;
}

export function outputInstructions(requests: readonly string[], key = (path: string) => path) {
  const paths = new Map<string, string>(), cancelled = new Set<string>();
  for (const request of requests) {
    const outside = outsideFences(request), czech = czechRequest(outside);
    const text = outside.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]+\b/gi, "address");
    // A condition in the next sentence can make even an imperative conditional.
    // An alternative in a separate prohibition ("do not list or search") does not make an output optional.
    const directives = text.split(/[.!?;](?:\s+|$)|\n/u);
    const ambiguous = directives.some(part => czechCondition(part) || conditional.test(part
      .replace(/\b\d+ or (?:higher|lower|more|less)\b/giu, "threshold")
      .replace(/\bagainst (?:the )?(?:supplied|provided) example\b/giu, "against the reference")
      .replace(/(?:^\s*(?:do not|don't|no)\b|,\s*(?:no|without)\b)[^,;]*/giu,
      prohibition => prohibition.replace(/\bor\b/giu, " "))));
    // A data rule can be conditional while a separate output instruction is absolute.
    // A condition on the delivery itself, a choice, or a later exception still wins.
    const scoped = ambiguous && !directives.some(part =>
      /^\s*(?:example\s*:|optionally\b|instead\b)/i.test(part)
      || /\b(?:if|unless|optional\w*|instead|example|or)\b/i.test(part)
        && /\b(?:create|write|save|output|file|deliver|omit|skip|ignore|export|generate|produce|nothing)\b/i.test(part));
    let listing = false;
    for (const raw of directives) {
      const line = raw.trim().replace(/\s+/gu, " ");
      if (!line) continue;
      const bullet = /^[-*] +/.test(line);
      const statement = line.replace(/^[-*] +/, "").replace(lead, "");
      if (ambiguous && !(scoped && /^(?:output\s*:|save\s)/i.test(statement) && !conditional.test(statement))) continue;
      const directive = cancel.test(statement) ? undefined : czechDirective(line.replace(/^[-*] +/, ""), czech);
      if (directive?.outputs.length || directive?.listing || (directive && !bullet)) {
        listing = directive.listing;
        for (const path of directive.outputs.map(literalPath)) if (path) { paths.set(key(path), path); cancelled.delete(key(path)); }
        continue;
      }
      const instruction = destinationFirst(statement.replace(/^output:\s*(?=create |write |save )/i, "")
        .replace(/^(?:finally|then|at (?:the )?end|when (?:done|finished)|afterwards),? +/iu, "")
        .replace(/^(?:read|inspect|p[řr]e[čc]ti|na[čc]ti) .+? (?:and|then|a|pot[eé]) /iu, ""));
      const remove = cancel.test(instruction);
      if (!remove && !create.test(instruction) && !(listing && bullet)) { listing = false; continue; }
      const body = instruction.replace(remove ? cancel : create, "").replace(qualifier, "").split(input, 1)[0];
      if (!body && !remove) { listing = true; continue; }
      listing = listing && bullet;
      for (const item of body.split(/, *(?:(?:and|a) )?| (?:and|a) /iu)) {
        const path = literalPath(item.replace(create, "").replace(qualifier, ""));
        if (!path) break;
        const id = key(path);
        if (remove) { paths.delete(id); cancelled.add(id); }
        else { paths.set(id, path); cancelled.delete(id); }
      }
    }
  }
  return { requested: [...paths.values()], cancelled };
}

export const requestedOutputs = (requests: readonly string[]) => outputInstructions(requests).requested;
