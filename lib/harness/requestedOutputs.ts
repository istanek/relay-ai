/**
 * A deliberately small subset of user instructions with literal workspace outputs.
 * Paths elsewhere (including spans in examples, input lists and plans) are not obligations.
 * Ambiguous requests remain for semantic review. These names never authorize an action.
 */
import { outsideFences } from "./requestedSpans";

const lead = /^(?:(?:please|pros[ií]m|also|tak[eé]|je[sš]t[eě])[, ]+)*/iu;
const create = /^(?:create|write|generate|produce|save|export|vytvo[řr]|napi[šs]|vygeneruj|ulo[žz]|exportuj|outputs?|deliverables|v[yý]stupy)(?:[ :]+|$)/iu;
const qualifier = /^(?:(?:the|a|these|following|new|two|both|files?|named|called|to|as|into|oba|dva|nov[éeýy]|soubory?|do|jako)[ :]+)*/iu;
const cancel = /^(?:skip|omit|drop|ignore|do not (?:create|write)|don't (?:create|write)|vynech|p[řr]esko[čc]|nevytv[aá][řr]ej) +/iu;
const conditional = /(?:^|[^\p{L}])(?:if|unless|optional(?:ly)?|or|instead|example|pokud|jestli|nebo|voliteln[eě]|nap[řr][íi]klad|p[řr][íi]padn[eě])(?:[^\p{L}]|$)/iu;
const pathStart = /^(?:([`"'])([\p{L}\p{N}_. /\\-]+)\1|([\p{L}\p{N}_./\\-]+))(?=$|[ ,:])/u;
const input = / (?:from|using|based on|with data from|podle|ze?|pomoc[ií]) /iu;

/** Only explicit source comparisons impose an extra duty on ordinary text files. */
export function asksForComparison(request: string) {
  return /(?:^|[.!?;\n]\s*)(?:please )?(?:verify|validate|check|compare)\b[^.!?;\n]{0,120}\bagainst (?:the |their |original )*(?:inputs?|sources?)\b/iu
    .test(outsideFences(request));
}

/** Destination-last imperatives name the output after a description, never an arbitrary path in prose. */
function destinationFirst(instruction: string) {
  const action = instruction.replace(/^follow (?:the |its )?instructions to /i, "");
  const description = /^(?:write|save|export|restore) (?:[\w-]+ ){0,5}(?:configuration|config|original|report|result|output|document|data|file) /i;
  if (!description.test(action) || /\b(?:not|never|instead|without|avoid|except)\b/i.test(action)) return instruction;
  const match = /^(?:to|as|into) (.+)$/i.exec(action.replace(description, ""));
  return match && literalPath(match[1]) ? "create " + match[1] : instruction;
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
    const text = outsideFences(request);
    // A condition in the next sentence can make even an imperative conditional.
    // An alternative in a separate prohibition ("do not list or search") does not make an output optional.
    const directives = text.split(/[.!?;](?:\s+|$)|\n/u);
    if (directives.some(part => conditional.test(part
      .replace(/\b\d+ or (?:higher|lower|more|less)\b/giu, "threshold")
      .replace(/\bagainst (?:the )?(?:supplied|provided) example\b/giu, "against the reference")
      .replace(/(?:^\s*(?:do not|don't|no)\b|,\s*(?:no|without)\b)[^,;]*/giu,
      prohibition => prohibition.replace(/\bor\b/giu, " "))))) continue;
    let listing = false;
    for (const raw of directives) {
      const line = raw.trim().replace(/\s+/gu, " ");
      if (!line) continue;
      const bullet = /^[-*] +/.test(line);
      const instruction = destinationFirst(line.replace(/^[-*] +/, "").replace(lead, "")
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
