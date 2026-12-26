/** Named projects can share a workspace. Resolve names against the user's
 * request, never a tool's search terms or a model's proposed selection. */
const normalize = (text: string) => text.normalize("NFC").toLowerCase();
const tokens = (text: string) => new Set(normalize(text).match(/[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu) ?? []);
const generic = new Set(("a an and as at after before by decision decisions details file files for from has in into is it knowledge memory " +
  "name names notes of on or preferences settings status that the to until uses when where which while with without workspace").split(" "));

function labels(text: string, fromUser = false) {
  const names = new Set<string>();
  const explicit = /\bproject(?:[ \t]+(?:named[ \t]+)?|[_:=-]+[ \t]*)(?:["'‘“\x60]([^"'’”\x60\n]{1,80})["'’”\x60]|([\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*))/giu;
  for (const match of text.matchAll(explicit)) {
    const name = normalize(match[1] ?? match[2]).trim();
    // A generated phrase such as "project fields" must never turn a common
    // noun into another project that future requests implicitly select.
    const named = match[1] || /^project[_:=-]|^project\s+named\s/i.test(match[0]) || /^\p{Lu}/u.test(match[2]);
    if (name && (named || fromUser) && (match[1] || match[2] === "A" || !generic.has(name))) names.add(name);
  }
  for (const match of text.matchAll(/(?:^|:\s+)([\p{Lu}][\p{L}\p{N}.-]*)\s+(?:uses|has|now uses)\b/gu)) {
    if (/\bproject\b/i.test(text)) names.add(normalize(match[1]));
  }
  for (const match of normalize(text).matchAll(/\b([\p{L}\p{N}.-]+)_project(?:_|\b)/gu)) names.add(match[1]);
  return names;
}

/** Keys and original user requests supply names even for legacy notes whose
 * values are just a code. Multiple names must all be requested to admit a
 * combined record. Never splice pieces of different records together. */
export function projectRecall(request: string, records: string[]) {
  const wanted = labels(request, true);
  const known = new Set(wanted);
  for (const text of records) for (const name of labels(text)) known.add(name);
  // A single letter such as A is only a project when explicitly labelled.
  const terms = tokens(request);
  for (const name of known) if (name.length > 1 && terms.has(name)) wanted.add(name);
  const key = [...wanted].sort().join("\n");
  function subjects(text: string) {
    const words = tokens(text), names = labels(text);
    for (const name of known) if (name.length > 1 && words.has(name)) names.add(name);
    return [...names];
  }
  function accepts(text: string, allowNeutral = false) {
    if (!key) return true;
    const names = subjects(text);
    return names.length ? names.every(name => wanted.has(name)) : allowNeutral;
  }
  // Old answers can quote superseded values. Use the journal for gaps and
  // explicit history requests, without mixing it with current saved facts.
  const covered = new Set<string>();
  if (key && !/\b(?:history|previously|original|formerly|used to|earlier (?:value|code|version))\b/i.test(request)) {
    for (const record of records) {
      const names = subjects(record);
      if (names.every(name => wanted.has(name))) for (const name of names) covered.add(name);
    }
  }
  function acceptsJournal(body: string) {
    if (!key) return true;
    const user = body.split("\n## Recorded answer\n")[0];
    return accepts(user) && accepts(body) && !subjects(body).some(name => covered.has(name));
  }
  // Multi-project prompts need a visible subject even for a learned note
  // whose key describes only the kind of preference.
  function attribution(text: string) {
    if (wanted.size < 2) return;
    const names = subjects(text);
    return names.length ? names : undefined;
  }
  return { key, accepts, acceptsJournal, attribution };
}

export type ProjectRecall = ReturnType<typeof projectRecall>;
