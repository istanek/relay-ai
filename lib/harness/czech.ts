/**
 * The Czech wording the completion rules understand: which files a sentence asks for and from which ones, and whether an
 * answer says that the work is done or checked. Pure rules over text; they authorize nothing.
 *
 * Precision comes first. A file read into a sentence that did not ask for it would hold back a finished task, a sentence
 * nobody recognizes only leaves the task as it was before these rules. So a verb counts at the start of its clause and in
 * the form of a request ("připrav", "můžeš připravit", "chci, abys připravil"), and what is asked for is a literal file
 * name, alone or right after a word for a file. "Skript, který uloží out.csv" asks for a script.
 *
 * Everything is compared without diacritics, because many people write "muzes pripravit".
 */

/** Lower case without diacritics, character for character: a place in the result is the same place in the text. */
export const fold = (text: string) => text.replace(/[^\x00-\x7f]/gu, char => {
  const plain = char.normalize("NFD")[0];
  return plain.length === char.length ? plain : char;
}).toLowerCase();

const word = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, "u");
/** A condition, a choice or an example leaves open whether the file is wanted. */
const OPEN = word("pokud|jestli(?:ze)?|kdyz|kdyby(?:s|ste)?|nebo|anebo|bud|jinak|misto|volitelne|napr|napriklad|priklad|pripadne|popripade|"
  + "eventualne|treba|mozna|ledaze");
export const czechCondition = (text: string) => OPEN.test(fold(text));
/** In a folder the name alone says nothing about where the file belongs. */
const FOLDER = word("(?:pod)?sloz(?:ka|ky|ce|ku|kou|ek)|(?:pod)?adresar\\p{L}*|ploch[ay]|plochu|plose");
/** "Potřebuji připravit deck.pptx. Co tam dát?" is about the user's own work. */
const ADVICE = word("jak|co|kdy|proc|porad\\p{L}*|vysvetl\\p{L}*|navod\\p{L}*|navrhn\\p{L}*|tip\\p{L}*|napad\\p{L}*");
const ASK_FIRST = word("zeptej|souhlas\\p{L}*|svolen\\p{L}*|povolen\\p{L}*|nemus\\p{L}*|necti|nectete|neotevirej|nepouzivej");

const IMPERATIVE = "(?:vytvor|vygeneruj|napis|sepis|zapis|uloz|exportuj|vyexportuj|priprav|udelej|sestav)(?:te)?";
const INFINITIVE = "vytvorit|vygenerovat|napsat|sepsat|zapsat|ulozit|exportovat|vyexportovat|pripravit|udelat|sestavit";
const PARTICIPLE = "(?:vytvoril|vygeneroval|napsal|sepsal|zapsal|ulozil|exportoval|vyexportoval|pripravil|udelal|sestavil)[aiy]?";
const READ = "(?:precti|nacti|projdi|prostuduj|zpracuj|analyzuj|pouzij|otevri|vezmi)(?:te)?";
const READ_INFINITIVE = "precist|nacist|projit|prostudovat|zpracovat|analyzovat|pouzit|otevrit|vzit";
const SAVES = /^(?:uloz|(?:vy)?export)/, WRITES = /^(?:nap|sep|zap)/, MAKES = /^v(?:ytvor|ygener)/;

/** Words that stand beside a request and change nothing about it. */
const FILLER = "(?:(?:mi|me|nam|si|se|ho|ji|je|to|toto|tedy|prosim(?: te| vas)?|laskave|jeste|take|taky|rovnou|ted|nyni|pak|potom|pote|nasledne|"
  + "nakonec|nejprve|nejdriv|dale|zaroven|znovu|z (?:toho|nich|nej|ni)|pro (?:me|nas)|od tebe|k (?:tomu|nemu|ni|nim))[, ]+)*";
const GREETING = "(?:(?:ahoj|cau|dobry den|hele|prosim(?: te| vas)?|tak|a|ted|nyni|jeste|take|taky|pak|potom|pote|"
  + "nakonec|nejprve|nejdriv|dale|zaroven)[,! ]+)*";
const POLITE = "(?:muzes|muzete|(?:ne)?mohl[aiy]? (?:bys|byste))";
const WISH = "(?:potrebuj[iu]|potrebujeme|potreboval[aiy]? bych(?:om)?|chci|chceme|chtel[aiy]? bych(?:om)?|rada? bych)";
const START = new RegExp(`${GREETING}(?:(?<asked>${POLITE})|(?<wished>${WISH}))?(?<that>(?: [^,]{1,30})?,? (?:abys|abyste))?(?![\\p{L}\\p{N}])[, ]*`, "uy");
const BOUNDARY = /[,:]\s+|\s(?:a|i|pak|potom|pote|nasledne)\s+/g;

/** A word for a file in the form a request puts it in. "Souhrn" or "kopii" is about another file, so those are not here. */
const ONE = "soubor|dokument|skript|program|report|web|modul|dotaz|navod|clanek|dopis|seznam|plan|obrazek|tabulku|zpravu|stranku|aplikaci|"
  + "prezentaci|poznamku";
const MORE = "soubory|dokumenty|skripty|reporty|tabulky|zpravy|stranky|obrazky|poznamky|testy";
const APART = "a|i|pro|na|o|za|pres|v|ve|k|ke|z|ze|s|se|do|od|u|pod|nad|podle|dle|pri|mezi|bez|pomoci|jak|aby|co|ne|ktery|ktera|ktere|kterou";
const COUNT = "dva|dve|tri|ctyri|oba|obe|tyto|tyhle|nasledujici|nove|male|kratke|jednoduche";
const NAMED = "(?:(?:s nazvem|se jmenem|jmenem|pojmenovan\\p{L}*|nazvan\\p{L}*)\\s+)?";
const DESCRIBED = new RegExp(`(?:(?:(?!(?:${APART})\\s)[\\p{L}\\p{N}-]+\\s+){0,4}(?:${ONE})|(?:(?:${COUNT})\\s+){0,3}(?:${MORE}))`
  + `(?:\\s*:)?\\s+${NAMED}`, "uy");
const LISTING = new RegExp(`${FILLER}(?:(?:(?:${COUNT})\\s+){0,3}(?:${MORE}))?\\s*:$`, "uy");
/** The same for a file that is only read: "ze souboru", "podle pokynů v". */
const GIVEN = new RegExp("(?:(?:cel[yeou]+|prilozen\\p{L}*|vstupni\\p{L}*|muj|moje|nas|nase)\\s+)*"
  + "(?:(?:data|dat|udaje|udaju|pokyny|pokynu|zadani|instrukce|instrukci|informace|informaci|sablony|sablonu|obsah|obsahu)\\s+(?:(?:v|ve|z|ze)\\s+)?)?"
  + "(?:(?:soubor[uy]?|dokument[uy]?|tabulk[uy])\\s+)?", "uy");
const SOURCE = /(?:z|ze|podle|dle|na zaklade|pomoci|s (?:vyuzitim|pouzitim))\s+/y;
const INTO = "do(?:\\s+(?:noveho\\s+)?(?:souboru|dokumentu|tabulky|skriptu))?|pod\\s+(?:nazvem|jmenem)|s\\s+nazvem";
const DESTINATION = { save: new RegExp(`(?:^|\\s)(?:${INTO}|jako(?:\\s+(?:novy\\s+)?(?:soubor|dokument))?)\\s+`, "g"),
  write: new RegExp(`(?:^|\\s)(?:${INTO})\\s+`, "g"), make: /(?:^|\s)(?:do\s+(?:noveho\s+)?souboru|pod\s+(?:nazvem|jmenem)|s\s+nazvem)\s+/g };
const RESULT = /(?:vysledek|vysledkem|vystup|vystupem)\s+(?:ma byt|bude|musi byt|at je)\s+(?:v\s+)?(?:novy\s+)?(?:soubor[u]?\s+)?/y;
const PATH = /(?:([`"'])((?:(?!\1).)+)\1|„([^“”"]+)[“”"]|[\p{L}\p{N}_./\\-]*[\p{L}\p{N}_-]\.[a-z][a-z0-9]{0,11})(?=$|[\s,:)])/iuy;
/** What may follow a name that belongs to the request: "report.md s tabulkou", never "data.csv použij jako vstup". */
const TAIL = /\s*(?:$|[,:(–-]|(?:a|i|s|se|pro|kde|o|z|ze|podle|dle|na zaklade|pomoci|obsahujic\p{L}*|kter\p{L}*|v nemz|ve kterem)(?![\p{L}\p{N}]))/uy;
const NEXT = new RegExp(`(?:\\s*,\\s*(?:(?:a|i)\\s+)?|\\s+(?:a|i)\\s+)${FILLER}`, "uy");
const SUBORDINATE = word("jak|aby|abys|co|kdyz|kter\\p{L}*|jenz|jez|ne");
const FUNCTIONAL = new RegExp(`${FILLER}(?:(?!(?:${APART})\\s)[\\p{L}\\p{N}-]+\\s+){0,3}(?:(?<query>dotaz)|regularni vyraz|regexp?)(?=[\\s,]).{0,100}?`
  + "(?<![\\p{L}\\p{N}])(?:kter\\p{L}*|co|pro|na|aby|jenz)(?![\\p{L}\\p{N}])", "uy");
const CONSTRAINED = new RegExp("(?:spln|vyhov|dodrz|respektuj)\\p{L}*\\s[^.!?\\n]{0,60}?(?:omezeni\\p{L}*|kriteri\\p{L}*"
  + "|(?:nasledujici\\p{L}*|tyto|temto|vsechny) podmink\\p{L}*)|^(?:funkcni|akceptacni) (?:pozadavky|kriteria|testy)\\s*:", "u");

export type CzechDirective = { outputs: string[]; sources: string[]; listing: boolean; functional: boolean };
export type CzechRequest = { folder: boolean; advice: boolean; database: boolean };

/** What the whole request says about its sentences: files go to a folder, it asks for advice, it is about a database. */
export function czechRequest(request: string): CzechRequest {
  const text = fold(request);
  return { folder: FOLDER.test(text), advice: ADVICE.test(text) || text.includes("?"), database: /\bsql\b|\bselect\b|databaz/.test(text) };
}

const test = (pattern: RegExp, text: string, at: number) => { pattern.lastIndex = at; return pattern.exec(text); };
const skip = (pattern: RegExp, text: string, at: number) => at + (test(pattern, text, at)?.[0].length ?? 0);
const filler = new RegExp(FILLER, "uy");

/** The names of a list, from `at` on: each alone or after a word for a file. `checked` is how many need no TAIL check. */
function names(text: string, plain: string, at: number, described: RegExp, checked: number) {
  const paths: string[] = [];
  let end = at;
  for (let next = skip(filler, plain, at);;) {
    const found = test(PATH, text, next) ?? test(PATH, text, next = skip(described, plain, next));
    if (!found) break;
    const quoted = found[2] ?? found[3], after = next + found[0].length;
    if (quoted !== undefined && !/\.[a-z][a-z0-9]{0,11}$/i.test(quoted)) break;
    if (paths.length >= checked && !test(TAIL, plain, after)) break;
    paths.push(quoted === undefined ? found[0] : `\`${quoted}\``);
    end = after;
    const more = test(NEXT, plain, after);
    if (!more) break;
    next = after + more[0].length;
  }
  return { paths, end };
}

/** One sentence. Undefined when it holds no request in Czech, so that the English rules read it. */
export function czechDirective(sentence: string, request: CzechRequest): CzechDirective | undefined {
  const text = sentence.normalize("NFC").trim().replace(/\s+/gu, " "), plain = fold(text);
  if (text.length > 1000 || plain.length !== text.length) return undefined;
  const opening = test(START, plain, 0), from = opening?.[0].length ?? 0, { asked, wished, that } = opening?.groups ?? {};
  const forms = [IMPERATIVE, ...(that ? [PARTICIPLE] : asked || (wished && !request.advice) ? [INFINITIVE] : [])].join("|");
  const reads = asked || wished ? `${READ}|${READ_INFINITIVE}` : READ;
  const verbs = [...plain.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_./\\\\-])(?:(?<make>${forms})|(?<read>${reads}))(?=[\\s:]|$)`, "gu"))]
    // "Zápis" and "nápis" are nouns.
    .filter(verb => verb.index >= from && !/^[zn]á/i.test(text.slice(verb.index)));
  const result: CzechDirective = { outputs: [], sources: [], listing: false, functional: false };
  const guarded = ASK_FIRST.test(plain) || czechCondition(text);
  const given = test(RESULT, plain, from);
  if (given) result.outputs.push(...names(text, plain, from + given[0].length, DESCRIBED, 1).paths);
  if (!verbs.length) return given && result.outputs.length ? settle(result, request) : undefined;

  const boundaries = [...plain.matchAll(BOUNDARY)].map(mark => ({ start: mark.index, end: mark.index + mark[0].length }));
  const clause = (at: number) => boundaries.filter(mark => mark.end <= at && mark.start >= from).at(-1);
  const source = (at: number, end: number) => {
    const by = test(SOURCE, plain, at);
    const found = by && names(text, plain, at + by[0].length, GIVEN, Infinity);
    if (!found?.paths.length || found.end > end) return at;
    result.sources.push(...found.paths);
    return found.end;
  };
  let recognized = false;
  verbs.forEach((verb, index) => {
    const name = verb[0], after = verb.index + name.length;
    const infinitive = new RegExp(`^(?:${INFINITIVE}|${PARTICIPLE}|${READ_INFINITIVE})$`).test(name);
    // "Můžeš mi vysvětlit, jak načíst data a uložit je": the question governs the verbs after it.
    if (infinitive && SUBORDINATE.test(plain.slice(from, verb.index))) return;
    const next = verbs[index + 1], end = next ? clause(next.index)?.start ?? next.index : text.length;
    let start = skip(filler, plain, clause(verb.index)?.end ?? from);
    start = skip(filler, plain, skip(/\s+/y, plain, source(start, verb.index)));
    const before = plain.slice(start, verb.index).trim();
    if (verb.groups?.read) { if (!before) result.sources.push(...names(text, plain, skip(/\s+/y, plain, after), GIVEN, Infinity).paths); return; }
    const kind = SAVES.test(name) ? "save" : WRITES.test(name) ? "write" : "make";
    // "Výsledek ulož do X": what is saved may come first, a sentence about something else may not.
    if (before && (kind === "make" || SUBORDINATE.test(before) || !/^[\p{L}\p{N}\s_./-]*$/u.test(before))) return;
    recognized = true;
    if (!before) {
      result.functional ||= Boolean(functional(plain, skip(/\s+/y, plain, after), request));
      if (index === verbs.length - 1 && test(LISTING, plain, skip(/\s+/y, plain, after))) result.listing = true;
    }
    const rest = plain.slice(after, end), found: string[] = [];
    let done = after;
    for (const into of rest.matchAll(DESTINATION[kind])) {
      const between = rest.slice(0, into.index), at = after + into.index + into[0].length;
      if (between.includes(",") || SUBORDINATE.test(between) || /ž[eE]\s/.test(text.slice(after, at))) break;
      const listed = names(text, plain, at, /(?:)/y, 1);
      if (listed.paths.length && at < end) { found.push(...listed.paths); done = listed.end; break; }
    }
    if (!found.length && !before) {
      let at = skip(filler, plain, skip(/\s+/y, plain, after));
      at = skip(filler, plain, skip(/\s+/y, plain, source(at, end)));
      const listed = names(text, plain, at, DESCRIBED, MAKES.test(name) || kind !== "make" ? 1 : 0);
      found.push(...listed.paths); done = Math.max(listed.end, at);
    }
    result.outputs.push(...found);
    for (const by of found.length ? plain.slice(done, end).matchAll(/(?<=\s)(?:z|ze|podle|dle|na zaklade|pomoci|s (?:vyuzitim|pouzitim))\s/g) : [])
      source(done + by.index, end);
  });
  if (!recognized && !given) return result.sources.length && !guarded ? result : undefined;
  if (guarded) result.sources = [];
  return settle(result, request);
}

/** A file that goes to a folder named in words has a place these rules cannot tell. */
function settle(result: CzechDirective, request: CzechRequest): CzechDirective {
  return request.folder ? { ...result, outputs: [], sources: [], listing: false } : result;
}

/** "Dotaz" is also a question somebody asks, so it counts only where the request is about a database. */
function functional(plain: string, at: number, request: CzechRequest) {
  const found = test(FUNCTIONAL, plain, at);
  return found && (!found.groups?.query || request.database);
}
export const czechConstraints = (sentence: string) => CONSTRAINED.test(fold(sentence.trim()));

const TESTED_WITH = new RegExp("(?:^|[.!?;\\n]\\s*)(?:pros[ií]m )?(?:otestuj|ov[eě][rř]|zkontroluj|vyzkou[sš]ej)(?:te)?"
  + "(?: (?:to|ho|ji|je|v[yý]sledek|dotaz|soubor))?(?: pomoc[ií]| p[rř][ií]kazem| p[rř]es)?(?: p[rř][ií]kazu)? +\x60([^\x60\\n]+)\x60", "giu");
/** Commands the user named as the test of the result. */
export const czechTests = (request: string) => Array.from(request.normalize("NFC")
  .matchAll(TESTED_WITH), match => match[1]);

/** What an answer says it about. "it" stands for a name in backticks (claimsProof in lib/harness/completion.ts). */
const WORK = "(?:soubory?|dotaz|vysledek|vysledky|vystup|skript|vyraz|reseni|kod|vse|vsechno|to|it|report|tabulka|stranka|[\\p{L}\\p{N}_-]+\\.[a-z0-9]+)";
const DELIVERED = word("hotov[oayi]?|dokoncen[oayi]?|(?:vytvoril|ulozil|zapsal|napsal|pripravil|vygeneroval|dokoncil|exportoval|dodal|overil)[aiy]?"
  + "|(?:vytvoren|ulozen|zapsan|napsan|pripraven|vygenerovan|exportovan|dodan|overen)[oayi]?|uspesne");
const CHECKED = word(`(?:kontrol[ay]|test[y]?)\\s+(?:\\p{L}+\\s+)?prosl[aoiy]?|prosl[aoiy]?\\s+(?:vsemi|vsechny|vsechn\\p{L}*)\\s+(?:kontrol|test)\\p{L}*`
  + "|(?:overil|otestoval|vyzkousel|zkontroloval)[aiy]? jsem"
  + "|jsem (?:\\p{L}+ )?(?:overil|otestoval|vyzkousel|zkontroloval)[aiy]?|(?:overeno|otestovano|vyzkouseno)"
  + `|${WORK} (?:je|jsou|byl[aoiy]?) (?:\\p{L}+ )?(?:overen|otestovan|vyzkousen|spravn)[aoyei]?|(?:funguje|funguji) (?:spravne|jak ma)`);
/** A report of a check that failed is a useful handback, whatever it says was finished on the way. */
const CHECK_FAILED = /(?:kontrol|test|overen)\p{L}*.{0,48}(?<!\p{L})(?:selhal|nepros|nelze|nejde|nedostupn|nemoh)/u;
const DENIED = /(?<!\p{L})(?:neni|nejsou|nebyl\p{L}*|nikdy|nelze|nemohu|nemuzu|nemohl\p{L}*|nedokaz\p{L}*|nepodaril\p{L}*(?: se)?(?: mi)?)(?:\s+\p{L}+){1,3}/gu;
const UNTRIED = /(?<!\p{L})(?:ne(?:over|otestov|testov|vyzkous|zkous|zkontrolov|spust)\p{L}*|bez (?:otestovani|overeni|vyzkouseni))/u;

/** Whether a Czech answer says that the work was delivered; with a failed check beside it, only that it holds. */
export function czechDelivery(prose: string) {
  const text = fold(prose.normalize("NFC")), said = text.replace(DENIED, " ");
  return CHECK_FAILED.test(text) ? CHECKED.test(said) : DELIVERED.test(said) || CHECKED.test(said);
}
const STILL_OPEN = word("pokud|az|dokud|mel[aoy]? by|je treba|nutne|prosim|zda|jestli");
/** Whether a Czech answer says that the work was checked and holds. One that says it was not is honest, whatever else it says. */
export function czechProof(prose: string) {
  const text = fold(prose.normalize("NFC")), said = text.replace(DENIED, " ");
  return !UNTRIED.test(text) && !/(?<!\p{L})(?:neni|nebyl\p{L}*)\s+(?:\p{L}+\s+)?(?:overen|otestovan|vyzkousen)/u.test(text)
    && said.split(/[.!?;](?:\s|$)|\n/).some(sentence => CHECKED.test(sentence) && !STILL_OPEN.test(sentence));
}
