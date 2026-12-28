/** Named projects can share a workspace. Resolve names against the user's
 * request, never a tool's search terms or a model's proposed selection. */
const normalize = (text: string) => text.normalize("NFC").toLowerCase();
const tokens = (text: string) => new Set(normalize(text).match(/[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu) ?? []);
/** Words that follow or precede "project" in everyday sentences and note keys ("the project README", "project_deploy_steps").
 * Taken for a name, one of them hid every other note of the workspace. A project really called so is named in quotes. */
const everyday = new Set((
  // Grammar
  "a an and any are as at after be been before but by can did do does each every for from had has have he her here his how i if in into is it "
  + "its just me must my need needs next no not now of on one or other our please she should so some than that the their them then there these "
  + "they this those to until up us was we were what when where which while who whose why will with without would you your yes also another "
  + "because both current existing first last main new old only same side sub whole "
  // Compounds: project-wide, project-specific
  + "agnostic based driven focused internal level local oriented owned private public related scoped shared specific wide "
  // What a project has
  + "access api app application apps architecture area areas artifacts asset assets audit automation background backlog backup board branch "
  + "branches budget bug bugs build builds calendar changelog chat ci class cli client clients code codebase codes color colors colour colours "
  + "command commands comments commit commits communication component components config configs configuration constraints contact contacts "
  + "content contents context contract contracts contributors conventions coordinator copy cost costs credentials customer customers data "
  + "database date dates db deadline deadlines decision decisions deliverable deliverables dependencies dependency deploy deployment deployments "
  + "deploys description design detail details dev developer developers development diagram dir directories directory doc docs documentation "
  + "documents domain draft editor email endpoints engineer entry env environment environments error errors estimate estimates example examples "
  + "facts feature features feedback field fields file files focus folder folders format formatting framework frameworks functions goal goals "
  + "guide guidelines handoff health help history hooks host hosting id idea ideas identifier images info information infrastructure inputs "
  + "install installation instructions integration integrations interface inventory issue issues items journal key keys kickoff kind knowledge "
  + "language languages launch layout lead leader leads library libraries license licence lifecycle limits link links lint linter list location "
  + "log logging logo logs maintainer maintainers maintenance management manager managers map meeting meetings member members memory metadata "
  + "metrics migration milestone milestones model models module modules monitoring name names naming network note notes number objective "
  + "objectives onboarding operations options organisation organization outline output outputs overview owner owners package packages page pages "
  + "path paths people performance permissions phase phases plan planning plans platform policies policy port ports preference preferences "
  + "priorities priority problem problems process processes product production progress proposal purpose quality question questions readme "
  + "record records refactor reference references release releases repo report reporting reports repository request requirement requirements "
  + "research resource resources result results review reviews risk risks roadmap role roles root rule rules run runner running runs schedule "
  + "schema schemas scope script scripts sdk secrets security server servers service services session settings setup site size skills source "
  + "sources spec specification specifications specs sprint stack staff staging stage stages stakeholder stakeholders standard standards start "
  + "state status step steps storage store story strategy structure style styles styling subject summary support syntax system systems target "
  + "targets task tasks team teams tech technologies technology template templates tested testing tests theme ticket tickets time timeline "
  + "timelines timezone title todo todos tool tooling tools topic tracker tracking translation type types typing ui unit units update updates "
  + "upload url urls usage use user users uses utilities values variables vendor version versions video vision ways website work workflow "
  + "workflows workspace "
  // Languages and tools people put there: "our project Python version"
  + "android angular aws azure bash css django docker electron eslint excel express figma flask gcp git github gitlab go golang gradle html ios "
  + "java javascript jest jira json kotlin kubernetes laravel linux macos maven mongodb mysql nextjs node nodejs npm php pnpm postgres "
  + "postgresql powershell prettier python rails react redis ruby rust sql sqlite svelte swift tailwind terraform typescript vite vue webpack "
  + "windows xcode yaml yarn"
).split(" "));

/** "README.md" and "Overview.docx" are as ordinary as "README". */
const ordinary = (name: string) => everyday.has(name) || everyday.has(name.split(".")[0]);
/** Before an unknown name these speak of the project at hand: "our project Python version", never "for project Birch". */
const atHand = /(?:^|[^\p{L}\p{N}])(?:an?|another|any|each|every|its|my|our|some|that|their|this|your)\s+$/iu;

function labels(text: string, fromUser = false) {
  const names = new Set<string>();
  const explicit = /\bproject(?:[ \t]+(?:named[ \t]+)?|[_:=-]+[ \t]*)(?:["'‘“\x60]([^"'’”\x60\n]{1,80})["'’”\x60]|([\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*))/giu;
  for (const match of text.matchAll(explicit)) {
    const name = normalize(match[1] ?? match[2]).trim(), lead = text.slice(0, match.index);
    if (!name || (!match[1] && match[2] !== "A" && ordinary(name))) continue;
    const link = /^project([_:=-])/i.exec(match[0])?.[1] ?? "", capital = /^\p{Lu}/u.test(match[2] ?? "");
    // A key links the name to the word. In a sentence a colon or a hyphen does not: "about the project: deploys run on Fridays".
    const linked = link === "_" || link === "=" || Boolean(link && (capital || (!fromUser && /(?:^|[\n:])\s*$/.test(lead))));
    // A lowercase word after "project" is a name only where a record knows it (mentions below).
    if (match[1] || linked || /^project\s+named\s/i.test(match[0]) || (capital && !(fromUser && atHand.test(lead)))) names.add(name);
  }
  for (const match of text.matchAll(/(?:^|:\s+)([\p{Lu}][\p{L}\p{N}.-]*)\s+(?:uses|has|now uses)\b/gu)) {
    if (/\bproject\b/i.test(text) && !ordinary(normalize(match[1]))) names.add(normalize(match[1]));
  }
  for (const match of normalize(text).matchAll(/\b([\p{L}\p{N}.-]+)_project(?:_|\b)/gu)) if (!ordinary(match[1])) names.add(match[1]);
  return names;
}

/** Whether a request speaks of a project the records know: by a name written as one, or by the word beside "project".
 * "How does invoicing work?" does not ask for a project because a note is called project_invoicing_rules. */
function mentions(request: string, name: string) {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(`(?<![\\p{L}\\p{N}]|[\\p{L}\\p{N}][-.])${literal}(?![\\p{L}\\p{N}]|[-.][\\p{L}\\p{N}])`, "giu");
  return Array.from(request.normalize("NFC").matchAll(found)).some(({ 0: word, index, input }) => /^[\p{Lu}\p{Lt}\p{Lo}]/u.test(word)
    || /\bproject[\s_:=-]+["'‘“\x60]?$/iu.test(input.slice(0, index))
    || /^["'’”\x60]?\s+projects?\b/iu.test(input.slice(index + word.length)));
}

/** Keys and original user requests supply names even for legacy notes whose
 * values are just a code. Multiple names must all be requested to admit a
 * combined record. Never splice pieces of different records together. */
export function projectRecall(request: string, records: string[]) {
  const wanted = labels(request, true);
  const known = new Set(wanted);
  for (const text of records) for (const name of labels(text)) known.add(name);
  // A single letter such as A is only a project when explicitly labelled.
  for (const name of known) if (name.length > 1 && mentions(request, name)) wanted.add(name);
  const key = [...wanted].sort().join("\n");
  function subjects(text: string) {
    const words = tokens(text), names = labels(text);
    for (const name of known) if (name.length > 1 && words.has(name)) names.add(name);
    return [...names];
  }
  // A note without a project is left out only where it could be another project's by mistake: the project asked for has
  // notes of its own, and the workspace knows a second one. Otherwise it may well belong to the task.
  const apart = [...known].some(name => !wanted.has(name)) && records.some(record => subjects(record).some(name => wanted.has(name)));
  function accepts(text: string, allowNeutral = false) {
    if (!key) return true;
    const names = subjects(text);
    return names.length ? names.every(name => wanted.has(name)) : allowNeutral || !apart;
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
