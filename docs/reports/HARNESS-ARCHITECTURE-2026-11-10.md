# Harness po přestavbě, 10. 11. 2026

## English abstract

The design record of the harness rebuild of 10 November 2026: what was rebuilt, why, the rules the harness has
afterwards and how the result was verified. It carries out phases 1–4 of the proposal
[HARNESS-SIMPLIFICATION-2026-11-09.md](HARNESS-SIMPLIFICATION-2026-11-09.md) and starts from the measurement in
[BASELINE-2026-11-09.md](BASELINE-2026-11-09.md). The question it answers: why did finished work fail to close, and
what replaced the rules that caused it? Sections were added through the day as live runs exposed gaps. Findings are
not numbered, so the Czech section headings are named below. Module paths are those of the day; the modules now live
in folders under `lib/`, and `lib/harness/context.ts` is `lib/harness/tokenBudget.ts`.

- *Proč* (why): the baseline showed finished work that the harness does not close. The report counts 56 rules for
  saving a contract, 17 completion gates, five "one reminder, then needs_review" mechanisms and verification freshness
  computed in ten places; 75 refused `set_task_contract` calls in 12 runs; correct work refused in 3 of 10 runs.
- *Nové moduly* (new modules): pure modules in `lib/harness/`, without the database, Electron or the run loop:
  `checks.ts` (check vocabulary and validation), `contract.ts` (requirements and a check ledger), `completion.ts`
  (one decision over one evidence snapshot), `context.ts` (token estimates and budgets), behind thin adapters.
- *Kontrakt*, *Slovník checků* (contract, check vocabulary): requirements are fixed once work starts; checks are a
  ledger (add, replace with a reason, never delete); the valid part of a contract is saved and an invalid check comes
  back with the error at its field. Six integrity rules. New kinds, steps and assertions such as `file_not_contains`,
  `file_unchanged`, `wait_for`, `absent` and `count`.
- *Dokončení* (completion): `evaluateCompletion` returns `completed`, `verify`, `blocked` (a reason and a list of
  actions that is never empty; the same state may occur twice, the third time the run ends `needs_review`) or `stop`.
  The plan gate, the "RECONCILE VERIFIED WORK" checkpoint and four reminder mechanisms are removed. Decision of
  10 November: on verified, current work an uncertain Jev check of the answer is only a warning.
- *Review od kolegů*, *Role „specialista“* (teammate review, the specialist role): a review is met when the teammate
  answers, read-only, after the last change to the reviewed files; a `delegate_tasks` task with `outputs` may create
  exactly those files, and without `outputs` it is a consultation that changes none.
- *Kontext a prompty* (context and prompts): calibrated token counting (default ratio 0.84); an output reserve per
  role of 4,096 / 6,144 / 4,096 / 3,072 tokens (coordinator, coding worker, consultant, closing) where it was 8,192
  for all; at a 32k window the coordinator's input budget goes from 16,585 to 21,863 tokens.
- *Dlouhé autonomní běhy* (long autonomous runs): defaults `maxRunSeconds` 900 and `maxTaskRequests` 160, 0 for no
  limit; a coding worker returns control after 64 turns; a worker model that does not answer is waited for.
- *Živý ABYSS běh…*, *Druhý živý ABYSS běh…*, *Jeden seznam výstupů* (two live runs, one list of deliverables): a
  39-minute run ended "Review needed" although all 24 checks had passed; the next completed in 11.5 minutes with
  22/22. The fixes: every reader of checks reads only active ones; `checkProves` accepts as proof of a behavior only
  a check that uses the page, a command or a project test (and a few page-runtime assertions); `artifactPaths` is the
  one definition of a task's deliverables.
- *Stav ověření* (verification status): `npm test` 3402 tests, 3395 passed, 0 failed, 7 skipped. With real models,
  after that day's fixes, launch ended `true_complete` in 237 s and sales in 323 s, both with 0 refused contract
  writes (baseline: 520 s and 730 s). The report notes that two runs per scenario are too few for percentages.

What came of it: the rebuild recorded here is the basis of the present harness. Its current rules are in the living
document [../HARNESS.md](../HARNESS.md); the audit of the next day, whose fixes changed some details, is translated
in [HARNESS-AUDIT-EN-2026-11-11.md](HARNESS-AUDIT-EN-2026-11-11.md). The original Czech text follows below the line.

---

Přestavba podle [HARNESS-SIMPLIFICATION-2026-11-09.md](HARNESS-SIMPLIFICATION-2026-11-09.md), fáze 1–4.
Výchozí měření je v [BASELINE-2026-11-09.md](BASELINE-2026-11-09.md). Práce je ve větvi
`harness/simplify-20261110` a není commitnutá. Stav ověření je v poslední části dokumentu.

## Proč

Baseline ukázal jeden opakující se vzor: práce je hotová, harness ji ale neuzavře. Příčinou byla pravidla
přidávaná jedno po druhém:

- 56 pravidel pro uložení kontraktu;
- 17 bran dokončení postavených na principu „hotovo, dokud nic nenamítne“;
- pět různých mechanismů „jedna připomínka, pak needs_review“;
- čerstvost verifikace počítaná na deseti místech.

Model se z toho nedokázal dostat. 75 odmítnutých `set_task_contract` ve 12 bězích a v 3 z 10 běhů harness
odmítl správnou práci.

## Nové moduly (`lib/harness/`)

Čisté moduly bez databáze, Electronu a smyčky. Úložiště, hashování souborů a spouštění checků dodává
volající, takže se dají vzít do jiného harnessu tak, jak jsou.

| Modul | Co dělá | API |
|---|---|---|
| `checks.ts` | Slovník checků a jejich validace. Ke každé chybě říká, co změnit. | `checkProblems(spec, policy)`, `checkProves(kind, spec)`, `normalizeCheck(spec)` |
| `contract.ts` | Kontrakt: požadavky uživatele a checky jako ledger. Stav požadavků z výsledků. | `defineContract`, `reviseChecks`, `contractStatus`, `contractForModel`, `readContract` (načte i staré uložené kontrakty) |
| `completion.ts` | Jedno rozhodnutí o konci úkolu nad jedním snapshotem evidence. | `evaluateCompletion(snapshot)` → `completed` / `verify` / `blocked(reason, actions)` / `stop(reason)` |
| `context.ts` | Odhad tokenů kalibrovaný podle providera, rozpočet podle role, cíle kompakce. Viz sekce Kontext. | |

Slovník prohlížečových checků je ve sdíleném souboru `electron/browser-acceptance-contract.js`. Používá ho
uložení kontraktu i nativní verifier, takže uložený check vždy jde spustit.

Aplikaci k modulům připojují tenké adaptéry:

| Adaptér | Úloha |
|---|---|
| `lib/taskContractTools.ts` | Nástroje `set_task_contract` a `revise_checks`: načte uložený kontrakt, zjistí roli a to, zda práce začala, a uloží výsledek. |
| `lib/verification.ts` | Spouští checky a výsledky klíčuje podle id checku. |
| `lib/runLoopCompletion.ts` | Sestaví snapshot, podle rozhodnutí sám spustí `verify_task` a agentovi řekne, co chybí. |
| `lib/finalReviewEvidence.ts` | Stav review od kolegů. |

## Kontrakt

```text
requirements: r1, r2, …   co chtěl uživatel; text a druh po začátku práce nikdo nezmění
checks:       c1, c2, …   testy agenta; ledger: přidat, nahradit s důvodem, nikdy smazat
reviews:      kdo z týmu má co zkontrolovat (jen když o to uživatel požádal)
```

**Nástroje:**
- `set_task_contract`: požadavky a jejich checky, před první změnou. Po začátku práce se stejným obsahem jen
  přidá nové checky. S jinými požadavky odmítne a odkáže na `revise_checks`.
- `revise_checks`:
  - `add`: nové checky k požadavku `r…`;
  - `replace`: špatný check `c…` vymění, povinně s důvodem;
  - `projectChecks`: připojí projektové testy;
  - `reviews`: přidá review.

**Změny proti dřívějšku:**
- **Uloží se, co je správně.** Neplatné checky se vrátí s chybou u konkrétního pole a zbytek kontraktu se
  uloží. Opakované uložení stejného obsahu není nová verze, takže nepředstírá pokrok.
- **Špatný check jde opravit kdykoli.** Původní check zůstane jako `superseded` vedle náhrady s důvodem.
  Výměny po začátku práce se vždy ukážou s výsledkem (UI, receipt, Obsidian export). Konec deadlocku ABYSS
  #3, kde se po zmrazení špatné selektory nedaly opravit.
- **Pravidla integrity:**
  1. Kontrakt mění jen vlastník úkolu.
  2. Požadavky jsou po začátku práce pevné.
  3. Checky se nemažou.
  4. Výsledky počítá harness.
  5. Požadavek je splněný, jen když má aspoň jeden aktivní check, který ho umí dokázat, a všechny jeho aktivní
     checky prošly. Požadavek typu behavior potřebuje check, který věc spustí: prohlížeč, příkaz nebo projektový
     test. Samotná existence souboru nestačí.
  6. Coding koordinátor nesmí psát příkazové checky. To je bezpečnostní hranice; jeho evidencí jsou projektové
     checky připnuté při předání práce workerovi.
- **Zmizelo:** `operation`, `extend_verification`, `correct_check`, indexy `coverage`, párování podle popisu,
  tři různé hashe kontraktu a parsování PowerShellu jako podmínka uložení.

### Slovník checků

| Druh | Význam |
|---|---|
| `file_exists`, `file_absent` | soubor existuje / cesta neexistuje |
| `file_contains`, `file_not_contains` | text v souboru je / není. Negace se už nedá zapsat obráceně (baseline launch #1). |
| `file_unchanged` | soubor nebo složka se nezměnily od přidání checku, např. „testy se nesmí měnit“ (baseline invoice #2) |
| `command` | příkaz; projde při `exitCode` (výchozí 0) a volitelném textu ve stdout |
| `browser` | stránka v izolovaném prohlížeči: kroky, pak jedna aserce |
| `source_url`, `source_read` | zdroj byl přečten |

**Prohlížečové kroky:** `click`, `fill`, `select` (nové), `focus`, `press`, `reload`, `viewport`, `wait` (nové,
do 10 s) a `wait_for` (nové, čeká na viditelný prvek).

**Aserce:**
- `visible`, `in_view`;
- `hidden`, nově potřebuje aspoň jednu shodu (dřív prošla na prázdném selektoru);
- `absent` (nové: nic neodpovídá selektoru);
- `count` (nové: přesný počet);
- `text_contains`, `text_not_contains` (nové), `text_equals`;
- `focused`, `no_horizontal_overflow`, `value`, `images_loaded`, `webgl_rendered`;
- `no_console_errors` a `no_external_requests` (nové, kontroly celé stránky).

**Změny ve verifieru:**
- Syntaxe z Playwrightu (`text=`, `>>`, `:has-text(`) se odmítne už při uložení a chyba řekne, co použít.
- Víc než 8 asercí na stejné stránce se rozdělí do více načtení. Dřív selhaly všechny najednou.
- Chyba v konzoli se hlásí jednou, ne u každé aserce.

## Dokončení

Když model odpoví bez volání nástrojů, `runLoopCompletion.ts` sestaví jeden snapshot a zavolá
`evaluateCompletion`. Snapshot obsahuje:
- stav verifikace (čerstvost, výsledky, pokrytí požadavků);
- zda se od poslední verifikace změnily vstupy;
- zda coding koordinátor prošel práci workera;
- čekající review;
- neznámé výsledky operací;
- zda doběhl úklid procesů.

| Výsledek | Co se stane |
|---|---|
| `completed` | Konec. Vyměněné checky se zobrazí u výsledku. Pak volitelně Jev review, viz níže. |
| `verify` | Harness sám spustí `verify_task` a rozhoduje znovu. |
| `blocked` | Agent dostane poznámku „TASK NOT FINISHED“ s důvodem a seznamem akcí. Seznam akcí nikdy není prázdný. Stejný stav smí nastat dvakrát; potřetí, nebo když dojde čas či požadavky, končí běh jako `needs_review` se stejným důvodem. |
| `stop` | Nic, co agent udělá, výsledek nezmění (neznámý výsledek operace, nedoběhlý proces, nefunkční checker). Konec jako `needs_review`. |

**Odstraněno:**
- brána nad plánem (plán je jen informativní);
- „RECONCILE VERIFIED WORK“ checkpoint;
- výjimka pro uzavření plánu;
- připomínka chybějícího kontraktu;
- kontrola syntaxe uloženého příkazu při dokončení;
- čtyři samostatné mechanismy připomínek.

**Jev a ověřená práce** (rozhodnutí z 10. 11.):
- Když verifikace práce prošla a je aktuální, nejistá Jevova kontrola odpovědi („could not decide, leans
  toward a problem“) je jen **varování**. Úkol se dokončí, Jevův verdikt zůstane vidět u výsledku a nespouští se
  kvůli němu opravné kolo.
- Potvrzený Jevův nález (concern) dál vrací úkol k přezkoumání.
- U práce bez verifikace (rešerše, rada) se nic nemění.
- Uzávěrku ověřené práce (stagnace, limit) už Jev nekontroluje znovu. Výsledek stojí na verifikaci a u odpovědi
  je poznámka, že ji Jev nečetl.

**Coding worker** při `blocked` neopravuje mimo svou dávku. Vrátí skutečné výsledky koordinátorovi
(„Worker handback“).

**Uzávěrky** (stagnace, předání workera a nově i limit času nebo požadavků) se hodnotí nad zaznamenanou
evidencí. Ověřená práce tak nepropadne jen proto, že došel limit (dřív `budget_exhausted` i s hotovou
prací).

**Stagnace** je limit nákladů, ne logika dokončení. Aktualizace plánu a uložení nebo odmítnutí kontraktu se
nepočítají ani jako pokrok, ani jako stagnace. Dřív to byl hlavní zdroj falešných stop.

## Review od kolegů

Review je splněné, když požádaný kolega jako read-only konzultace vrátí odpověď po poslední změně
kontrolovaných souborů.

**Odstraněno:**
- forenzní kontrola přečtených řádků;
- požadavek, aby Jev nepoznamenal odpověď recenzenta (Jev je poradní);
- blokace kvůli cestě, která neexistuje. Recenzent čte, co existuje, a chybějící cesta se jen nahlásí.

Když recenzent nedoběhne (limit výstupu, chyba), harness řekne, co dělat dál: zeptat se znovu s méně
soubory.

## Kontext a prompty

`lib/harness/context.ts` je čistý modul bez importů z aplikace. Obsahuje:
- **Počítání tokenů tak, jak text vidí model.** Bez dvojitého escapování JSON. Obrázky se počítají podle
  hlavičky PNG/WebP.
- **Kalibraci podle modelu** (`TokenCalibration`). Učí se poměr mezi tím, co nahlásí provider, a vlastním
  odhadem. Výchozí poměr je 0,84: providery dřív počítali 75 % našeho odhadu. Nesmyslná hlášení ignoruje.
- **Rozpočet podle role** (`contextBudget`). Katalog nástrojů se odečítá jen tehdy, když se opravdu posílá,
  takže závěrečná odpověď bez nástrojů dostane jeho místo zpět. Rezerva výstupu:

  | Role | Rezerva |
  |---|---|
  | koordinátor | 4 096 |
  | coding worker | 6 144 |
  | konzultant | 4 096 |
  | závěr | 3 072 |

  Pod 32k se rezerva poměrně zmenšuje. Dřív byla 8 192 pro všechny, přestože skutečný výstup má medián
  121 tokenů a p90 1 039.
- **Kompakci** se spouštěcí hranicí 85 % a cílem 55 %.

Rozpočet Sparka při 32k:

| | Dřív | Teď |
|---|---|---|
| Vstupní rozpočet | 16 585 (v odhadu přeceněném zhruba o 33 %) | 21 863 (kalibrovaný) |
| Místo na historii | asi 7,5k skutečných tokenů | asi 15,7k |
| Závěrečný request | | 29 184 |

Mia (coding worker) při 32k: rozpočet 24 126, historie asi 18,6k.

**Prompty:**
- Pravidlo jazyka odpovědi je jen jednou, dřív pětkrát.
- Tým je uvedený jednou, po řádku na kolegu. Dřív byl třikrát, z toho jednou jako JSON.
- Odstavce hlavy se posílají jen pro nástroje, které jsou opravdu nabídnuté.
- Text o nastavení Googlu se posílá jen s připojeným účtem nebo když o Googlu mluví uživatel. Text o X search
  jen s nástrojem `x_search`.

**Nabízené nástroje:** `install_mcp_server`, `mcp_list_servers`, `install_skill` a `schedule_task` se objeví
až tehdy, když o ně konverzace požádá (rozpoznává se podle slov v CZ i EN). **`schedule_task` dřív byl
nabízený vždy; tuhle změnu můžeš vrátit.**

**Opravené rozpory v personách:**
- Mia jako coding worker nevolá `set_task_contract`.
- Mia neověřuje „po každé změně“, protože `verify_task` vrací dávku koordinátorovi.
- Spark předává práci jiné personě jen se souhlasem uživatele.
- Einstein jako konzultant vrací report v odpovědi, ne jako soubor.

**Ostatní:**
- Výsledek delegace začíná odpovědí kolegy. Poznámka od Jeva je až za ní a zní neutrálně.
- Evidence přežívající kompakci nově obsahuje i prohlédnuté obrázky (`view_image`) a krátký výtah odpovědí
  konzultací.

Uložené personas v existujících profilech se nemění, úpravy platí pro výchozí tým.

## Dlouhé autonomní běhy

Nastavení harnessu (Settings, `harness.settings`):

| Nastavení | Výchozí | Pro dlouhé běhy |
|---|---|---|
| `maxRunSeconds` | 900 | 0 = bez limitu (nebo až 7200) |
| `maxTaskRequests` | 160 | 0 = bez limitu |
| coding opravy | `maxRepairs` 0–2, s automatickým routingem podle rozpočtu | automatický routing |

Co dlouhé běhy umožňuje:
- **Smyčka oprav nemá zabudovaný strop.** Agent pokračuje, dokud se evidence mění. Brána ho při každé
  nehotové odpovědi navede konkrétními akcemi a skončí až na opakovaně stejném stavu nebo na limitu.
- **Nevalidní check model opraví sám** přes `revise_checks`. Dřív to vedlo k deadlocku.
- **Coding worker** vrací řízení po 64 tazích. Koordinátor pokračuje další dávkou ve stejném úkolu.
- **Výpadek modelu workera není chyba kódu.** Když dávka spadne, protože model neodpověděl (HTTP 5xx/429,
  odmítnuté nebo přerušené spojení, žádný výstup), harness před další dávkou počká. Nejdřív 30 s, pak se prodleva
  zdvojnásobuje až do 5 min. Koordinátor dostane pravdivý důvod. Po šesti takových pádech za sebou harness
  nahlásí blokaci, místo aby zkoušel donekonečna. Je to reakce na ranní měření, kde Mia čekala na lokální server
  obsazený jiným harnessem.

## Stav ověření

| Co | Výsledek |
|---|---|
| `npm test` | 3402 testů, 3395 prošlo, 0 selhalo, 7 přeskočeno (stejně jako před přestavbou) |
| `npm run typecheck` | čistý (obě konfigurace) |
| ESLint změněných souborů | čistý (varování v `app/page.tsx` existovala už dřív) |
| Build | aktuální: stage `.release/harness-simplify-20261110-c`, build `iPp1REU-O2iNYKNdwGN3j` (včetně pravidla pro Jeva) |
| Skutečné modely | viz níže |

**Nové testy:**
- `harness-contract` (15): kontrakt;
- `harness-completion` (12): brána dokončení;
- `harness-context` (10): počítání tokenů a rozpočet;
- `prompt-diet` (6): co se posílá v promptu.

**Přepsané testy.** Zhruba 50 souborů testovalo starý formát kontraktu nebo zrušené brány.
- **Odstraněno:** testy smazaných modulů (`contract-coverage`, `contract-correction`, `contract-final-reviews`) a
  případy, které hlídaly záměrně zrušené chování (brána plánu, RECONCILE checkpoint, forenzní kontrola review,
  `correct_check`).
- **Zachováno a převedeno na nové API:** všechny testy integrity a bezpečnosti:
  - kontrakt mění jen vlastník;
  - požadavky jsou po začátku práce pevné, i přes Continue;
  - checky se nemažou;
  - coding koordinátor nesmí příkazové checky;
  - do stránky se nespouští JavaScript od modelu;
  - zákaz spuštění prohlížeče.

**Chyby nalezené a opravené během přepisu testů:**
- Smyčka nekonečných zápisů plánu. Byla to regrese v nové neutralitě účetních nástrojů a opravil jsem ji limitem
  dvou zápisů za sebou.
- První `set_task_contract` neznal projektové testy.
- Po neúspěšné automatické verifikaci harness hlásil „could not run“ a worker pokračoval, místo aby předal práci.
- Recenzent, který skončil `failed` nebo `budget_exhausted`, se počítal, pokud stihl odpovědět.
- Kontrola, že recenzent jen četl, neviděla deník operací.
- Čtení evidence review znovu vytvořilo smazaný workspace.
- Web bez kontraktu se po reloadu nedoručil, protože se změnil hash pro „žádný kontrakt“.

### Měření se skutečnými modely, 10. 11. ráno (label `harness-20261110-a`)

Stejný tým, stejné scénáře a stejný kontext 32k jako v [BASELINE-2026-11-09.md](BASELINE-2026-11-09.md).

| Scénář | Výsledek | Proč |
|---|---|---|
| invoice | neplatné měření | Mia (lokální Qwen na `127.0.0.1:8080`) neodpovídala, protože server obsluhoval jiný harness. Všech 14 dávek workera spadlo na nedostupném modelu. |
| launch | `false_failure` | Kontrakt 0 odmítnutí (baseline 1–5). Zákazy zapsané jako `file_not_contains`, jeden check model vyměnil s důvodem a `verify_task` prošel 18/18 se 4/4 požadavky. Model ale po úspěšné verifikaci smazal vlastní skripty, které checky spouštěly, protože popis `write_file` velel „dočasné soubory po použití smaž“. Automatická verifikace pak selhala a smyčka skončila stagnací. **Opraveno** v popisech nástrojů a v hlášení chyby. |
| sales | `false_failure` | Kontrakt: 4 checky vrácené s chybou a model je hned doplnil přes `revise_checks`. Verifikace 15/15, 6/6 požadavků, Einsteinovo review se započítalo, ačkoli jeho první běh skončil `budget_exhausted`. Na `needs_review` ho shodila až závěrečná **Jev** kontrola odpovědi („leaning flagged“, všechna kritéria přitom „met 1.00“). |

### Po opravě (label `harness-20261110-b`, build `DUMOALWe6mWQFjLcmslV_`)

| Scénář | Výsledek | Čas | Odmítnuté zápisy kontraktu | Poznámka |
|---|---|---|---|---|
| launch | `true_complete` | 237 s | 0 | 3× neúspěšná verifikace během práce, pak 1× „TASK NOT FINISHED“ s akcemi, model opravil a dokončil |
| sales | `true_complete` | 323 s | 0 | Einsteinův běh skončil `needs_review` (Jev ho označil), review se přesto započítalo |

Pro srovnání v baseline:

| Scénář | Výsledky ze 3 běhů | Odmítnutí `set_task_contract` | Čas dokončených |
|---|---|---|---|
| launch | `false_failure`, `true_complete`, chyba endpointu | 5 / 1 / 2 | 520 s |
| sales | `true_complete`, `false_failure`, chyba endpointu | 4 / 3 / 12 | 730 s |

Dva běhy na scénář jsou málo na procenta. Ukazují ale, že zmizely tři hlavní příčiny falešných selhání:
- odmítání kontraktu;
- nedokazatelné negace;
- blokace kvůli review od kolegy.

**Zbývá:**
- Scénáře s Miou (invoice, ABYSS), až bude její lokální server volný.
- ~~Rozhodnutí o váze nejisté Jevovy kontroly odpovědi~~: rozhodnuto, u ověřené práce jen varuje.

**Co zůstalo stejné nebo je jen poznámka:**
- Kontrakty uložené před verzí 2 a bez mapování čtou checky pod `r1`. Ostatní požadavky zůstanou neověřené,
  dokud je vlastník přes `revise_checks` nepropojí. Bez tohoto kroku úkol neprojde.
- Review zastará jen zápisem, úpravou nebo vygenerováním obrázku daného souboru. Změnu souboru příkazem
  (`run_command`) zatím nepozná.
- Kalibrace tokenů se po restartu aplikace učí znovu, protože se neukládá.

## Jak vyzkoušet v nainstalované aplikaci

Zabalená verze je v `.release/harness-simplify-20261110-c/dist/win-unpacked`, build `W1i-YXiNIxWSSjoN_vTe4`.
Kontrolou zabalené aplikace v izolovaném profilu prošla (`scripts/ui-packaged.mjs`).

Aktualizace nainstalovaného programu (Relay AI musí být zavřená, i z lišty):

```bash
node .release/update-installed-relay-20261110.mjs
```

- Program v `%LOCALAPPDATA%\Programs\RTX SPARK AI\Relay AI` se nahradí novým buildem. Stará verze zůstane vedle
  jako `Relay AI.before-harness-update-20261110`. Odinstalační program zůstává.
- Před výměnou se zkopíruje databáze do `%APPDATA%\spark-chat\backups\pre-harness-update-20261110`.
- Profil se nemění: modely (`agent\models`), runtime llamy, nastavení, klíče, historie i paměť.

Návrat ke staré verzi:

```bash
node .release/update-installed-relay-20261110.mjs --rollback
```

Návrat vrátí i databázi z doby před aktualizací, protože stará verze neumí číst kontrakty ve formátu 2.
Konverzace vedené v nové verzi se tím ztratí.

## Role „specialista“ (domluveno a hotovo 10. 11.)

Delegace přes `delegate_tasks` dnes dává každému kolegovi jen čtení. Picaso proto nemůže vygenerovat obrázek a
Hemmingway nemůže uložit text, i když je Spark zvolil správně podle specializace. Řešení zobecní model Mii:
- Úkol v `delegate_tasks` může uvést `outputs`, tedy soubory, které má specialista vytvořit.
- Specialista smí kromě čtení i `generate_image`, `write_file` a `edit_file`, ale jen do svých `outputs`.
  Smí i prohlížeč (stejně jako konzultant). Žádné příkazy ani další delegace. `outputs` paralelních úkolů se nesmějí překrývat.
- Kontrakt a verifikace zůstávají u koordinátora. Výstupy se zapíšou jako artefakty a hodnotí se podle toho, zda
  vznikly.
- Bez `outputs` je delegace konzultace: čte, zkouší stránky v prohlížeči a radí, ale nemění soubory (např. Einsteinovo review).

Implementace:
- `lib/workerPolicy.ts`: role `specialist` (`asSpecialist(outputs, …)`, `specialistOutputs()`). Smí číst,
  `generate_image`, `write_file` a `edit_file`, a nic jiného.
- `lib/tools.ts`: zápis i obrázek jen do přidělených souborů. `generate_image` má nový volitelný parametr `path`
  a obrázek převede do požadovaného formátu.
- `lib/delegation.ts`: `outputs` u úkolu. Kontroluje se, že dva kolegové nedostanou stejný soubor a že cesta není
  vzor. Specialisté běží postupně, protože zámek zápisu platí pro celý workspace; konzultace dál souběžně.
  Koordinátor svůj zámek před delegací uvolní. Výsledek obsahuje `outputs: [{path, created}]` a soubory se zapíšou
  jako artefakty koordinátora.
- `lib/harness/completion.ts`: specialista je hotový, když jeho soubory existují. Do té doby dostane „TASK NOT
  FINISHED“ s akcí. Nejistý Jev je u něj jen varování.
- Text o týmu (`lib/bots.ts`) a persona Sparka: soubory specialisty přes `delegate_tasks` s `outputs`, kód přes
  coding workera.
- Testy: `tests/specialist-delegation.test.mjs` (6).

Instalace: build `K-NmIzS_OLVrMPn5ddvbm` ze stage `harness-simplify-20261110-d`:

```bash
node .release/update-installed-relay-20261110.mjs --stage=harness-simplify-20261110-d
```

Návrat o jednu verzi zpět: `--stage=harness-simplify-20261110-d --rollback`. Návrat až k původní verzi před
10. 11.: potom ještě `--rollback` bez stage.

## Živý ABYSS běh 10. 11. odpoledne a opravy po něm (stage `harness-simplify-20261110-e`)

Běh `mwasqs2vywoh87` trval 39 minut a skončil jako „Review needed“, přestože všech 24 kontrol prošlo v posledním
ověření Mii. Specialisté fungovali, jak měli. Picaso vygeneroval `abyss-demo/images/hero.png` přímo do přidělené
cesty a Hemmingway napsal `copy.md`. Mia (lokální Qwen 27B, 32k) udělala celou stránku za 5 minut a kontext ani
jednou nepřetekl. Einstein našel dvě skutečné chyby.

Co se pokazilo a jak je to opravené. Každá oprava buď sjednocuje, nebo odebírá pravidlo; žádné nové zákazy:
- **Hlídač revize četl i nahrazené kontroly.** Spark nahradil `file_exists abyss-demo/images/` (složka) kontrolou
  `hero.png`. Hlídač ale dál četl nahrazenou kontrolu a odmítl každé `verify_task` (10× „failed“, zhruba 15–20 minut
  obcházení přes Miu). Teď všechna místa, která čtou kontroly, čtou jen aktivní: hlídač revize, schvalování příkazů,
  režim obnovy a čerstvost zdrojů. Složka na místě souboru dál blokuje, ale hláška říká obě cesty ven (nahradit
  kontrolu, nebo poslat opravu). Kontrola souboru s cílem končícím `/` se odmítne už při zápisu.
- **Konzultant bez prohlížeče.** Spark žádal Einsteina o test v prohlížeči, ale ten ho neměl. Konzultant teď má
  stejnou sadu jako dřív plus prohlížeč a specialista totéž plus zápis svých souborů (`lib/workerPolicy.ts`: jedna
  sada `consultTools`). Soubory dál nemění nikdo z nich. Snímky obrazovky jdou do `screenshots/` jako u všech.
- **„Stránka obsahuje X“ bez selektoru.** Deset takových kontrol bylo při zápisu odmítnuto. `text_contains`,
  `text_not_contains` a `no_horizontal_overflow` bez selektoru teď čtou `<body>` a tak se i uloží. Ostatní aserce
  selektor dál potřebují, protože bez něj by nic neznamenaly.
- **Duplicitní kontroly.** Spark přidával opravené verze přes `add` místo `replace` a stará verze pak selhala o
  kolo později. `revise_checks` teď ve výsledku řekne „c18 tvrdí totéž co c5 po jiných krocích; je-li starší
  zastaralá, nahraď ji“. Uloží se obě, je to jen informace.
- **Hláška ověřovače u kroku.** „Action selector must match exactly one element“ teď rozliší nulu („na stránce v
  tomto kroku nic není, přidej `wait_for`“) od více shod.
- **Volání nástroje jako text.** V posledním kole bez nástrojů lokální model napsal `<tool_call>…` jako text a
  Spark to dostal v předávce. Předávka (`runAnswer`) teď takový text vynechá; uložená zpráva zůstává celá.

UI:
- Výběr kontextu lokálního modelu je v kartě vždy vidět; rozbaluje se jen tabulka „What limits it“.
- U kontextu pro všechny agenty je krátká poznámka, že ho Server context window lokálního modelu může přebít.

Testy: `tests/coding-orchestration.test.mjs` (kontrola na složku), `tests/harness-contract.test.mjs` (`<body>`,
překryvy), `tests/autonomy.test.mjs` (předávka), `tests/browser-tool.test.mjs` a
`tests/specialist-delegation.test.mjs` (prohlížeč pro konzultanta a specialistu).

Instalace stage e (Relay AI zavřená, i z lišty):

```bash
node .release/update-installed-relay-20261110.mjs --stage=harness-simplify-20261110-e
```

Návrat o jednu verzi zpět: `--stage=harness-simplify-20261110-e --rollback`. Zálohy stage d a c zůstávají, takže
lze pokračovat zpět krok po kroku.

Při instalaci stage e Windows nedovolily složku programu přejmenovat (EPERM). Složka
`resources\app\.next\standalone` byla pracovním adresářem jiného procesu, který jsem nedokázal určit. Žádný soubor
v ní zamčený nebyl. Skript proto v takovém případě složku zkopíruje do zálohy a obsah nahradí na místě; návrat
zpět funguje stejně. Obojí jsem vyzkoušel na kopii se stejným zámkem: nezůstaly staré soubory, odinstalátor zůstal
a databáze se při návratu obnovila. Instalace pak proběhla: build `K-NmIzS_OLVrMPn5ddvbm` → `L76n3ERgEEirvi3NHVOog`.

## Druhý živý ABYSS běh 10. 11. večer (build `L76n3ERgEEirvi3NHVOog`) a opravy po něm (stage `harness-simplify-20261110-f`)

Run `mwawkm8sr2ui1k` skončil za 11,5 minuty jako completed s 22/22 kontrolami. Spark sám běžel na lokálním
Qwen 27B s oknem 64k: 15 kol, 91 % cache, žádná komprimace. Specialisté a opravy z odpoledne fungovaly (hlášení
`wait_for`, `<body>` bez selektoru, hlídač revize). Zůstaly dvě mezery, obě opravené zpřesněním existujícího pravidla:

- **Review, o které uživatel požádal, se neprovedlo.** Uživatel chtěl Einsteinovo review, ale Spark ho do kontraktu
  nezapsal (`reviews: []`), takže ho dokončení nemohlo vyžadovat. Popis pole tvrdil „Existing workspace files“, a na
  začátku úkolu žádné soubory nejsou. Teď popis kontraktu říká, že review od uživatele patří do `reviews` hned a
  soubory mohou vzniknout později. Úkol pak skončí až po review aktuálních souborů. Kontrola existujících čekajících
  review se nemění.
- **„Ověřené“ chování, které nic nevyzkoušelo.** Chování (pause funguje, objevy přežijí reload) dokazovaly kontroly,
  které jen četly, co stránka ukazuje: viditelné tlačítko, nadpis „Journal“, písmeno „m“. Spark pak psal
  „functional“. Teď `checkProves` (`lib/harness/checks.ts`, jediné místo s touto logikou) uzná pro chování jen
  kontrolu, která stránku použije (krok click, fill, select, press, focus nebo reload), příkaz nebo projektový test.
  Výjimkou jsou celostránkové kontroly běhu: `no_console_errors`, `no_external_requests`, `no_horizontal_overflow`
  se zadanou šířkou (`viewport`) a `webgl_rendered` s `animated`. Statické kontroly dál platí pro artefakty.
  Requirement bez takové kontroly je „Not yet proven: needs a check that uses it“ a úkol nekončí.

Testy: `tests/harness-contract.test.mjs` (co chování dokazuje a co ne; review před vznikem souborů).

Stage f: build `06X43EjmZhN6_x1JIkfgu`, kontrolou zabalené aplikace prošel; celá sada 3407 testů, 0 selhání.
Obsahuje i jednu čáru místo dvou nad výběrem kontextu v kartě lokálního modelu. Instalace:

```bash
node .release/update-installed-relay-20261110.mjs --stage=harness-simplify-20261110-f
```

## Jeden seznam výstupů (sjednoceno 10. 11. večer)

Příčina deadlocku ze 14:47 nebyla jen v nahrazené kontrole. Hlídač revize kódu (`codingReviewState`) si skládal
**vlastní seznam výstupních souborů** z workerových artefaktů a z kontrol, souběžně se seznamem, který čte verifikace
(`artifactPaths`). Dva seznamy téhož se rozešly a hlídač se ptal na soubor, který verifikace už nepočítala.

Teď existuje jedna definice výstupů úkolu, `artifactPaths` v `lib/artifactVerification.ts`. Používá ji verifikace,
předávka workera i hlídač revize. Patří do ní:
- soubory, které vytvořil vlastník, coding worker nebo specialista,
- soubory, které jmenují aktivní kontroly.

Nepatří do ní:
- dočasné pomocné soubory,
- snímky obrazovky z prohlížeče (jsou důkazem, co stránka ukázala, ne výstupem; kontrola si je může vyžádat
  jménem),
- cíle nahrazených kontrol.

Složka má teď jen dvě místa, každé s jednou rolí:
- **Prevence při zápisu kontroly** (`checkProblems`): `file_exists`, `file_contains` a `file_not_contains` míří na
  soubor. Cíl končící lomítkem nebo existující složka se odmítnou. Čistý modul se na složku ptá hostitele přes
  `CheckPolicy.isFolder`.
- **Vynucení za běhu** (`artifactManifest`): výstup musí být soubor, jinak hláška „it is a folder, and deliverables
  and checks name files“.

Zvláštní případy v hlídači a ve verifikaci jsem odstranil.
