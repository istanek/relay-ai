# Technická příloha: současný agentní harness

Aktuální stav konsolidace z 3. 11. 2026 je v
[implementaci a ověření harnessu](HARNESS-CONSOLIDATION-2026-11-03.md#what-was-consolidated),
navazující na [audit spolehlivosti](HARNESS-RELIABILITY-AUDIT-2026-11-03.md).
Navazující změny z 4. 11. jsou popsány v
[kontraktech úkolů](HARNESS-CONTRACTS-2026-11-04.md) a
[ověřování, aktuálnosti review a opravách vlastních kontrol](ACCEPTANCE-REVIEW-2026-11-04.md).
Jde o společnou cestu harnessu; testovací kávový web nepřidává doménová pravidla
do produkčního runtime. Poslední ověřený náhled a měření jsou v
[technickém handoffu](TECHNICAL-HANDOFF-LOG.md).
Níže zůstává historický snímek zářijové implementace; jeho limity a rozdělení
odpovědností nepopisují současnou pracovní větev.

Stav zdrojů z 21. 9. 2026, pracovní větev `fix/handoff-continuation`. Příloha k [celkové architektuře](ARCHITECTURE-REVIEW.md) popisuje aktuální implementaci včetně dosud nevydaných oprav v této větvi. Neznamená, že je tato verze již v nainstalované aplikaci. Nejde o návrh, který by byl implementován automaticky podle tohoto dokumentu.

> Stav k 22. 9. 2026: tato příloha je datovaný snímek. Od jeho vzniku se změnilo:
> katalog nástrojů už neproudí z `tools.ts` do provider adaptérů, `llm.ts` ho
> předává přes `StreamCallbacks.tools` (typy v `lib/toolTypes.ts`); serveru
> llama.cpp se posílá projekce schémat bez počítaných mezí (`lib/llamaToolSchema.ts`);
> Auto režim se zastaví u destruktivních příkazů podle `lib/commandSafety.ts`
> (viz AUTONOMY.md); běhy zapisují JSON log do `<profil>/logs/` (`lib/log.ts`).
> Rozklad `runChatWithAccounts` je popsán v TECHNICAL-HANDOFF.md.

## 1. Co je dnes koordinátor

`lib/botTypes.ts` definuje výchozí profil Spark jako koordinátora. Jeho instrukce říkají, že má vlastnit výsledek, vybírat specialisty a porovnávat jejich důkazy. To je persona a instrukce jednoho modelu v běžné smyčce `runChat`; není to samostatný nadřazený proces.

Každý aktivní run má právě jednoho aktuálního odpovídajícího bota. Může udělat práci sám, předat aktuální běh schváleným handoffem nebo synchronně konzultovat omezené read-only workery. Při handoffu Spark nepokračuje paralelně jako pozorující nadřízený. Není implementovaný trvalý centrální Spark, který by sledoval všechny běhy, sám znovu spouštěl neúspěšné úkoly, kontroloval práci každého specialisty a přebíral ji zpět.

```mermaid
flowchart TD
  UI[Chat / Continue] --> API[POST /api/chat]
  S[Scheduler: tickTasks] --> B[beginRun: SQLite + controller + časový rozpočet]
  API --> B
  B --> E[executeRun: společný životní cyklus]
  E --> L[runChat: aktuální bot / model]
  L --> C[prepareMessages: historie + stav + paměť]
  C --> P[Provider streamTurn]
  P --> T[executeTool: validace / oprávnění / provedení]
  T --> DB[(SQLite: zprávy, výsledky, pozorování)]
  DB --> C
  T --> H[Handoff: souhlas a změna aktuálního bota]
  H --> L
  T --> D[Delegace: 1–3 read-only workery]
  D --> W[Samostatné dětské runy přes executeRun]
  W --> D
  D --> T
  L --> V[Kontroly kontraktu + volitelný Jev]
  V --> F[Stav runu + receipt + journal]
```

## 2. Vstup a vlastnictví běhu

Hlavní soubory: `app/api/chat/route.ts::POST`, `lib/runs.ts::{beginRun,activeRun,stopRun}`, `lib/execution.ts::executeRun`, `lib/db.ts::{insertRun,recoverInterruptedRuns,repairInterruptedCalls}`.

1. Chat API ověří konverzaci, zprávu/přílohy, oprávnění k jejím zdrojům a dostupný profil bota. Model/endpoint preferuje z profilu bota. Přechod lokálního modelu mezi stavy Load/Stop blokuje nový run používající příslušný server.
2. `beginRun` vytvoří durable run v SQLite včetně workspace, modelu, endpointu, počátečního `bot_snapshot` a `owner_pid`. V paměti procesu drží AbortController, deadline a funkci pro zbývající čas.
3. Jeden současný run na konverzaci vynucuje runtime i unikátní částečný SQLite index `one_active_run`. Konverzace vytvořené jako delegovaní workeři nelze ručně pokračovat jako editující chat.
4. Nová běžná zpráva resetuje kontrakt a plán konverzace. `resume:true` je zachová a použije workspace předchozího runu. Obě cesty resetují verification, zapisují skutečnou novou uživatelskou zprávu a vytvářejí nový run s novým rozpočtem.
5. Server vlastní pokračování práce. Odpojení SSE nebo navigace zavře pouze observer; nepošle automaticky Stop. Explicitní Stop abortuje příslušný run. Run vlastněný jiným živým procesem nelze tímto procesem zastavit.
6. Po pádu vlastníka se run označí `interrupted`. Před dalším spuštěním `repairInterruptedCalls` doplní chybějící výsledky zaznamenaných tool calls jako přerušené s upozorněním, že akce mohla proběhnout. Akce se automaticky nepřehrává.

Přetrvává historie a stav úkolu, nikoli živý zásobník smyčky, neukončené approval promises nebo rozpracovaný síťový stream. Continue proto není obnovení procesu od instrukce, kde skončil.

## 3. Smyčka model → nástroj → výsledek

Hlavní soubory: `lib/llm.ts::runChat/runChatWithAccounts` (skelet smyčky: řízení toku, streamovací callbacky, request s context retry), `lib/runLoopState.ts` (záznamy stavu: RunContext, RunLedger, Speaker, HandoffGuard, RecoveryCounters, OutputBudget, RepeatGuard, ProseState, LoopVerdict), `lib/runLoopTurn.ts` (context rejection, stream a output recovery), `lib/runLoopDispatch.ts::dispatchToolCall` (jedno volání nástroje, jeden řádek výsledku), `lib/runLoopHandoff.ts::createHandoffCallback`, `lib/runLoopCompletion.ts::evaluateFinalAnswer` (brány před přijetím finální odpovědi), `lib/runBudget.ts` (rozpočet uzávěru, kontextu a handoffu, texty důvodů), `lib/tools.ts::{availableTools,executeTool}`, `lib/provider.ts::streamTurn`, `lib/failures.ts::classifyFailure`.

- Před každým requestem se skládá prompt z identity a paměťového snapshotu daného bota, instrukcí pro Google účty, aktuálního kontraktu/plánu a výstupního i výzkumného rozpočtu. Snapshot identity/paměti se obnovuje při startu a změně identity, nikoli samostatným načtením všech osobních dokumentů v každém kole. Kapacita konkrétního modelu/serveru se zjišťuje přes `lib/modelContext.ts::modelContext`.
- Asistentova zpráva vznikne v DB před streamem; text a reasoning se checkpointují přibližně každých 250 ms. Mluvčí je zaznamenán snapshotem identity na zprávě.
- Tool call ID se přepíše na ID odvozené od uložené asistentovy zprávy, aby model opakující `call_0` nespojil výsledek s jiným kolem.
- Nástroje jednoho rodičovského requestu se vykonávají postupně. `executeTool` klonuje vstup, validuje schéma včetně neznámých klíčů a znovu ověřuje policy/oprávnění před spuštěním. Nabídka nástrojů modelu sama není jediná hranice.
- Výsledek se uloží i při chybě nebo Stop. Již zaznamenaná skupina volání dostane odpovídající výsledky také pro akce, které kvůli Stop nezačaly. To zachovává validní tool call/result páry pro další request.
- Úspěšná tool odpověď sama není důkaz, že celý úkol je hotový. `result.error`, timeout a nenulový exit kód příkazu se promítnou do chyby tool kroku. Klasifikace timeout rozlišuje vyčerpaný čas od uživatelova zrušení.
- Třetí po sobě jdoucí identická celá sada tool jmen a argumentů se neprovede; smyčka přejde ke shrnutí. To není sémantický detektor stagnace: měnící se rozsahy `read_file` nebo podobné dotazy mohou rozpočet spotřebovat dál.

## 4. Konkrétní rozpočty a automatické opravy

Zdroj: `lib/harnessSettings.ts`, `lib/outputBudget.ts`, `lib/runBudget.ts`, `lib/runLoopTurn.ts` (kontextový retry, output a stream recovery), `lib/runLoopHandoff.ts` (limit 4 předání), `lib/llm.ts`, `lib/researchBudget.ts`.

| Oblast | Současné chování |
|---|---|
| Kola rodiče | Výchozí 20, nastavení 1–100. Caller může snížit, nikoli překročit nastavení. |
| Délka runu | Výchozí 900 s, nastavení 10–7200 s. Caller může snížit. Čas approval je pozastaven. |
| Kontext | Výchozí 32768; nastavení 4096–1000000. Skutečný server/model může limit snížit. Nastavení nezaručuje podporu serverem. |
| Výstup jedné odpovědi | Doporučené nastavení 16384, povolené 128–65536. Reálný request respektuje modelové maximum a rezervu pro nezbytný vstup. |
| Závěrečné shrnutí | Jedno dodatečné kolo bez nástrojů při limitu kol; při blížícím se časovém limitu se rezervuje 20 % původního zbývajícího času, nejvýše 60 s a nejméně 1 s. Výstup shrnutí nejvýše 2048 tokenů (`prepareClosing` v `lib/runBudget.ts`); pomocné reduktory se vynechají. |
| Kontextový retry | Pokud provider odmítne kontext ještě před textem/reasoningem, jeden další pokus s výslovně hlášeným menším limitem nebo tlakem 0,65. Již provedené akce se neopakují. |
| Output recovery | Nanejvýš jedna automatická oprava čistě reasoningového vyčerpání odpovědi; snižuje thinking tam, kde to provider podporuje. Uříznuté tool argumenty se nikdy neprovedou. |
| Handoff | Nejvýše 4 schválená předání za run; žádné nové rozpočty pro příjemce. |
| Delegace | 1–3 workeři v dávce, nejvýše 6 za rodičovský run, bez vnořené delegace. |
| Worker | Nejvýše 8 kol a 300 s, současně omezen globálním nastavením a Stop/deadline rodiče. |
| X research | Nejvýše 4 passes sdílené rodičem a workery. Dvě po sobě evidované neúspěšné passes uzavřou X výzkum v daném runu. Rezervace před await brání překročení capu souběhem. |

Není zaveden společný obecný tokenový/finanční rozpočet pro všechny modelové požadavky rodiče a workerů. Statistika `promptTokens` je součet všech requestů; není to maximální zaplnění kontextu. Continue vytvoří nový run a nové run-local počitadlo oprav, delegací i X passes. Continue se nespouští automaticky po neúspěchu.

## 5. Kontext, archivy a kompakce

Hlavní soubory: `lib/context.ts`, `lib/observations.ts`, `lib/historicalArguments.ts`; persistované `agent_state`, `messages`, `observations` v `lib/db.ts`.

`estimateTokens` odhaduje text podle UTF-8 velikosti skutečně serializovaných zpráv / 3 a přidává odhad za obrázky. Nejde o tokenizer konkrétního modelu. Do rozpočtu patří katalog tools, výstup a bezpečnostní rezerva; systémové instrukce, kontrakt a plán jsou součástí serializovaného vstupu.

`prepareMessages` postupuje takto:

1. Z kompletní historie vytvoří jednotky: uživatelská zpráva nebo asistentova zpráva se všemi jejími tool výsledky. Obrázky se předávají jako transientní multimodální evidence až za celou skupinou tool výsledků, bez smyšlené uložené uživatelské zprávy.
2. Velké tool výsledky mají úplný originál v archivu. Od 10 KiB se při zápisu vytváří `obs_` handle. Plné znění je běžně dostupné po první dvě následující requestové pozice; starší nebo tlakem vynucený pohled používá označený výřez a případnou pomocnou sumarizaci.
3. Pod tlakem se rovněž projektují dlouhé **již zaznamenané** argumenty `write_file.content` a `edit_file.old_text/new_text`, pouze u dokončeného/chybového/zastaveného odpovídajícího tool výsledku. Vstup nad 4096 B a příslušné pole nad 2048 B dostane stabilní `args_` archiv obsahující přesný původní JSON argumentů.
4. Projekce argumentu nyní obsahuje pouze neprůhledný odkaz s instrukcí k `obs_recall`, nikoli kus zdrojového kódu. DB originál ani nový aktuálně vykonávaný argument se projekcí nepřepisuje.
5. Pokud to nestačí, odstraňují se nejstarší celé jednotky. Nejnovější uživatelská zpráva a poslední úplná jednotka zůstávají. Omitted IDs a pracovní paměť se ukládají do `agent_state`.
6. Paměť vzniká volitelným reduktorem, jinak označenou extraktivní kompilací. Google-derived historie se nepředává pomocnému cloudovému reduktoru. Text paměti je omezen přibližně 4400 B; následně se ještě binárně zkrátí podle skutečné velikosti serializovaného kontextu. Tím se opravuje chyba, kdy uvozovky/escapy HTML překročily původní pevnou rezervu.

`obs_recall` vrací originál v UTF-8 bezpečných 4KiB stránkách a ověřuje stejnou konverzaci. `history_recall` stránkuje uložený text zpráv a příloh; není náhradou za přesný archiv dlouhých tool argumentů. Sumarizace je fallible evidence, nikoli nová autoritativní instrukce.

Ochrana po skutečně pozorovaném selhání: `assertWritableArgument` v `historicalArguments.ts` před `write_file` a `edit_file.new_text` odmítne vlastní syntetickou obálku s existujícím `args_` archivem téže konverzace. `old_text` smí obálku obsahovat, aby šel už poškozený soubor opravit. Obecné výpustky, cizí konverzace a běžné citované „…“ se plošně nezakazují. Toto není univerzální detektor poškozeného kódu nebo všech výřezových značek.

Záruka je zachování zdrojové historie a rozpočtu, nikoli zachování všech významových detailů v aktuálním promptu nebo schopnost modelu správný originál vyhledat.

## 6. Handoff v jednom runu

Zdroj: `lib/runLoopHandoff.ts::createHandoffCallback` (callback předaný nástroji; jediné místo, které přepisuje mluvčího a nastavuje handoff guard; rozpočet příjemce přebírá `adoptHandoffCapacity` v `lib/runBudget.ts`), `lib/toolApprovals.ts::approveBotHandoff`, `lib/tools.ts` větev `handoff_to_bot`, `lib/handoffContext.ts`, `lib/handoffContinuation.ts`.

- Předání musí být jediný tool call daného kola; musí být povoleno profilem odesílatele a směřovat k jeho povolenému teammate. Worker předávat nesmí.
- Souhlas uživatele je vždy vyžádán v kódu, i v coding režimu Auto. Pending approval je jednorázový záznam v paměti procesu. Čas čekání neukrajuje výpočetní čas runu.
- Po souhlasu se znovu ověří team settings, identita/model příjemce, zdrojová oprávnění a lokální runtime. Pak se změní aktuální bot, endpoint, model, kontextová kapacita a persona ve stejné smyčce.
- Tool výsledek uvádí `status: completed`, `approved: true`, `active_bot_id` a strukturované `work`. Dokončen je transfer, ne uživatelský úkol.
- `handoffContext` sestaví šest obsahových oblastí: objective, artifact, evidence, status, blockers, nextAction; doplní attachments a source. Vše pochází z DB, ne z nově vygenerovaného tvrzení modelu.
- Artefakty pocházejí pouze z úspěšného zaznamenaného write/edit/image výsledku s `verified:true`, SHA-256, bezpečnou relativní cestou a runem ve stejném workspace. Jde o historický hash, ne o čerstvou kontrolu současného souboru. Packet je omezen na nedávné zprávy a několik referencí; neobsahuje celý pracovní strom.
- `approvedHandoffInstruction` opakovaně připomíná v systémové identitě, kdo je příjemce, že approval skončilo a že starší hlas patří jinému botovi. Úzký detektor celých krátkých EN/CZ odpovědí pozná opakovanou žádost o stejné předání. První výskyt stáhne z UI a provede nejvýše jednu opravu, dovoluje-li čas a počet kol. Další výskyt končí `needs_review`. Citace, jiní příjemci, skutečný textový výsledek a nová coding approval se nesmí zaměnit za tento případ.

Guard zůstává aktivní i po plánování nebo neúspěšném tool kroku; takový krok nečiní starou žádost o transfer platnou. Nejde o obecný detektor „tato odpověď neudělala práci“.

Je nutné rozlišovat původní `conversation.bot_id` / počáteční `run.bot_snapshot` a mluvčího uvnitř běhu. Handoff zde mění runtime identitu a message snapshots; neimplementuje trvalého dohlížejícího Sparka. Nový run začíná přes `beginRun` podle profilu konverzace.

## 7. Delegace a hranice read-only workerů

Zdroj: `lib/delegation.ts::{delegateTasks,delegatedRuns,workerResult}`, `lib/workerPolicy.ts`.

Rodič připraví samostatný prompt pro každý subtask. Volitelně vybere povoleného teammate/model a až čtyři konkrétní obrázky. ID obrázkových příloh musí patřit rodičovské konverzaci. Dětská konverzace dostává prompt a vybrané obrázky, nikoli automatickou kopii celé rodičovské historie. Sdílí workspace a zdrojová omezení účtů.

Celá dávka se rezervuje v SQLite transakci před první inferencí. Workeři pak běží souběžně přes `executeRun`, omezení sleduje AsyncLocalStorage. Policy se uplatňuje při nabídce tools i při dispatchi. Aktuální whitelist zahrnuje čtení/soubory/obrázky, web a X search, fetch, observation/history recall, skill read, vlastní update_plan a povolené read-only Google nástroje. Neobsahuje zápis souborů, příkazy, generické MCP volání, změny osobní paměti, handoff ani další delegaci.

Rodič čeká na všechny sourozence v dávce, i když jeden selže. V této větvi tedy během konzultace sám nemutuje workspace. Stop rodiče se propaguje abortem k workerům a jejich síťovým požadavkům. Výsledkem jsou stav, chyba, evidence v odpovědi, usage a reference na dětský run/chat; text odpovědi je omezen na 18000 znaků s příznakem truncation. Rodič má findings vyhodnotit a provést případné změny.

Současná implementace není systém paralelních coding specialistů s izolovanými worktrees ani automatickým merge. Read-only worker může mít kvalitní či nekvalitní závěr; samotný status `completed` nevytváří nezávislý důkaz pravdivosti jeho analýzy.

## 8. Kontrakty, verification a dokončení

Zdroj: `lib/tools.ts` větve `set_task_contract`/`verify_task`, `lib/verification.ts::verifyTask`, `lib/runLoopCompletion.ts::evaluateFinalAnswer` (odpověď bez tool calls: stará potvrzenka handoffu, automatické `verify_task`, volitelný Jev) a `runResumeVerification` (kontrola při Continue), `lib/execution.ts`, `lib/receipts.ts::buildReceipt`.

Kontrakt je strukturovaná interpretace modelu: objective/scope/constraints/acceptance/decisions/risks/checks. Není novým uživatelským souhlasem. Po zaznamenané workspace akci **v aktuálním runu** jej `set_task_contract` nesmí nahradit. Sada workspace akcí obsahuje write/edit/image/run_command i generické `mcp_call`.

Ověření provádí kód: příkaz musí skončit 0 bez timeoutu/cancel, `file_exists` musí být soubor, `file_contains` vyžaduje neprázdný očekávaný text a `source_url` dohledává úspěšný fetch přesného URL. Výsledky a evidence se ukládají s timestampem. Zápis a další potenciálně mutující akce včetně MCP invalidují staré verification. Metadata o existenci/hash nejsou funkční/browser test.

Když model vrátí finální text a kontrakt má checks bez platného passed verification, harness automaticky spustí verify_task. Selhání stáhne předčasný text a vrátí smyčku k opravě. Volitelný Jev/type-safe review může požádat o jednu sémantickou opravu; výhrada, vysvětlená překážka a zdržení, které se kloní k problému, končí `needs_review`, jiné zdržení dokončí běh s odznakem „Jev: not verified“ a výpadek služby s „Jev: unavailable“ (`reviewRoute`, rozhodnutí vlastníka 2026-09-25). Google-derived běhy tuto pomocnou revizi vynechávají.

Legitimní textový úkol může skončit bez tool calls. Není vynuceno, že každý run musí založit kontrakt. Bez smysluplného kontraktu a zapnuté/schopné sémantické revize tedy může modelová odpověď skončit `completed`, aniž by byla prokázána všechna uživatelova kritéria. Úzká handoff oprava tuto obecnou mezeru neřeší.

`executeRun` překládá konec do durable stavu `completed`, `needs_review`, `budget_exhausted`, `failed` nebo `stopped`; DB recovery přidává `interrupted`. V finally ukládá receipt, journal a volitelnou zálohu. Receipt zahrnuje konkrétní změny/hash, příkazy/exit kódy, zdroje, chyby, kontrakt, verification, sémantickou revizi a usage. Volitelné učení po úspěšném runu nemá přepsat již určený výsledek.

## 9. Scheduler

Zdroj: `instrumentation.ts::register`, `lib/scheduledTasks.ts`, `lib/cronSchedule.ts`, `app/api/tasks/route.ts`.

- Scheduler žije uvnitř běžícího Node procesu aplikace. Instrumentation jej nespouští během production buildu. Kontroluje frontu každých 5 s; není to služba operačního systému ani cloudový trvale běžící daemon.
- Persistuje definice úloh a vazby na jednotlivé runy. Každý výskyt vytváří novou konverzaci a běžný `executeRun`; nejde o automatické Continue předchozí konverzace.
- Definice má připnutý workspace, bot/model/endpoint, prompt a Google account grants. Pozdější změna výchozího workspace nesmí rutinu přesměrovat.
- Podporuje jednorázový čas, interval 5–525600 minut nebo pětimístný číselný cron s ověřenou timezone; nejvýše 100 uložených úloh. Cron a interval současně jsou odmítnuty.
- Claim používá `BEGIN IMMEDIATE`; run, vazba a další termín se uloží před kontaktem modelu. Současně smí běžet pouze jedna scheduled task napříč procesy sdílejícími DB. Ruční chaty tímto pravidlem nejsou globálně blokovány.
- Další interval se počítá od nyní; cron hledá nejbližší budoucí čas. Scheduler nespouští smyčku všech zmeškaných výskytů.
- Po jiném výsledku než `completed` se úloha deaktivuje s chybou k review. Nepokračuje v neomezeném automatickém retry. `pause` zastaví budoucí spouštění, `stop` navíc abortuje aktivní run.
- Po zavření aplikace se scheduler zastaví. Startup reconciliation zkontroluje přerušené vlastníky; nedokončená práce se nepřehrává naslepo.

## 10. Co skutečné modelové testy prokázaly a co ne

Nejde pouze o mock testy. Níže uvedený stress experiment použil skutečný lokální `Qwen3.8-27B-UD-Q4_K_M`, skutečné `executeRun`, SQLite a file tools v odděleném dočasném workspace. Žádné vymyšlené assistant/tool záznamy nebyly předpřipraveny. Test nezasahoval do instalovaného uživatelského profilu. Konfigurace byla 32768 kontext, 8192 výstup a **thinking=false**; výsledek nelze bez měření zobecnit na jiné konfigurace/modely.

Původní úkol požadoval self-contained HTML visualizer o 40000–71680 B, přesně 64×24 literal JSON sample hodnot, canvas, pause/resume, sensitivity a užitečnou příručku. HTML mělo vzniknout skutečnými write/edit kroky, poté šest konkrétních diagnostických příkazů a nezměněný nezávislý checker. To je náročnější cílený test kontextové zátěže, nikoli reprezentativní měření všech běžných chatů.

| Fáze | Pozorování | Výsledek |
|---|---|---|
| První run, limit 24 kol / 600 s | Přibližně 529 s modelové práce, 26 tool calls, 27774 agregovaných output tokenů, 422536 agregovaných input tokenů. Soubor 42428 B. Vzniklo 10 přesných archivů historických argumentů, 12 událostí kompakce a uložená pracovní paměť. | `budget_exhausted`; verification null. Původní kontextová výjimka se nezopakovala, ale úkol dokončen nebyl. |
| Nalezená chyba | Model zkopíroval starou inline historickou argumentovou obálku a značku vynechaného středu do skutečného `edit_file.new_text`, čímž poškodil JSON. | Reálný důvod pro odstranění inline source preview a nový předzápisový guard. |
| Continue stejné konverzace po opravě guardu, 12 kol / 240 s | Přibližně 80 s; 10× read_file, 1× search_files, 1× obs_recall. Měnil čtené rozsahy a některé znovu četl. Žádný zápis ani verify_task. Další kompakce proběhly bez kontextové chyby. | Znovu `budget_exhausted`. Původní zprávy/argumenty, kontrakt a checker beze změny; skutečné poškození neopraveno. |
| Nezávislý skutečný Electron/Chromium | Při načtení skutečného souboru JSON exception na „…“. Canvas neanimoval a ovládání nefungovalo. | Browser FAIL, ne pass. Sandbox nejprve způsobil pády rendereru; kontrola mimo sandbox potvrdila skutečnou chybu stránky. |

Fixture a důkazy jsou lokální, ne součást distribuovaného produktu: `tests/.tmp/live-compaction-J0d3tv/{smoke.db,live-smoke-report.json,continue-smoke-report.json,browser-result.json,visualizer-browser.png}`. Raw uživatelská data nebyla vkládána do regresních testů. Browser běžel s `--disable-gpu`; šlo o skutečný Chromium renderer, ne simulaci JS.

Regrese `tests/context-projection.test.mjs` + `tests/final-context-budget.test.mjs` prošly 7/7 a TypeScript prošel po guardu. Prokazují invarianty kódu včetně exact recall, nezměněných aktuálních argumentů, odmítnutí kopie vlastní obálky a možnosti opravit její výskyt v old_text. **Neprokazují, že daný skutečný model velkou úlohu dokončil.** V live Continue žádný zápis nenastal, takže nový guard tam neměl co odmítat.

## 11. Hlavní hranice pro další nezávislé review

1. **Vlastník výsledku není trvalý supervisor.** Po handoffu běží příjemce; není druhý Spark, který by hlídal jeho práci a automaticky vyřešil selhání.
2. **Single writer platí jen lokálně v daném toku.** Jeden run na konverzaci a čekání rodiče na read-only workery neznamenají globální workspace lease. Jiný ruční chat nebo scheduled run může zacílit stejný workspace. File hash guards pomáhají, ale nenahrazují orchestraci všech autorů.
3. **Kontrakt je modelový a jeho freeze je per-run.** Continue zachová starý kontrakt, ale nový run může před vlastní první workspace akcí zavolat set_task_contract. Současný kód tedy nedává trvalou neměnnost uživatelských acceptance kritérií přes všechny navazující runy.
4. **Completed není obecný důkaz splnění záměru.** Bez kontraktu lze ukončit textem; kvalita checks i významová úplnost závěru závisí na modelu a volitelném review. File existence/hash neprokazuje funkčnost aplikace.
5. **Kompakce chrání kapacitu a původní data, ne výkon modelu.** Latest user + poslední skupina jsou chráněny, starší detaily se mohou ztratit v pracovním promptu. Model může chybně kopírovat výřezy, neefektivně stránkovat nebo nevyužít recoverable originál. Zde uvedený stress a Continue to skutečně ukázaly.
6. **Detektory jsou záměrně úzké.** Handoff guard není obecný detector plan-only/echo-only dokončení; identical-call loop guard nepozná sémanticky stejné čtení s jinými parametry. Placeholder guard rozpoznává vlastní obálku známého archivu, ne libovolný neúplný zdrojový text.
7. **Run rozpočty nejsou celotaskový rozpočet.** Nové Continue či nový scheduled výskyt vytváří novou exekuci. Neexistuje jednotné durable počitadlo nákladů/retries pro libovolný řetězec pokračování.
8. **Scheduler vyžaduje běžící aplikaci.** Selhání deaktivuje rutinu; nemá samoopravující recovery plán. Approval požadovaný scheduled runem může čekat na člověka a blokovat další scheduled práci.

## 12. Možný centrální Spark: návrh, nikoli dnešní funkce

Případný další návrh by musel explicitně definovat persistentní task-owner stav nad jednotlivými runy, neměnná či autorizovaně verzovaná acceptance kritéria, vztah parent/worker/write authority, workspace lease nebo izolované pracovní stromy, společný nákladový/retry budget a události předání/ověření/eskalace. Dále by musel určit, kdy se odpovědnost vrací Sparkovi, jak získává čerstvé důkazy, co smí automaticky napravit a kdy předkládá přesnou překážku člověku.

Samotná změna persony nebo přejmenování `delegate_tasks` takový systém nevytvoří. Dnešní read-only konzultace, approved handoff packet, DB historie a verification jsou jeho možné stavební prvky; nemají být prezentovány jako hotový nepřetržitý dohled.

## 13. Orientace v regresích

| Testy | Primární oblast |
|---|---|
| `tests/harness.test.mjs` | Stream disconnect/Stop, durable runy, tool páry, kompakce, provider context retry, verified writes. |
| `tests/approvals.test.mjs` | Přesný jednorázový approval, Stop/reject, pozastavení timeoutu, command verification. |
| `tests/handoff-continuation.test.mjs` | Schválený transfer, úzký ack guard, nejvýše jedna oprava, planning/failed-read mezikrok, Stop a limit kol. |
| `tests/handoff-context.test.mjs` | Provenience a omezení předávacího packetu. |
| `tests/context-projection.test.mjs` | Skutečně serializovaný budget, zachování originálů, argumentové reference/recall, předzápisový guard. |
| `tests/final-context-budget.test.mjs`, `tests/output-budget.test.mjs` | Rezerva pro vstup/výstup/shrnutí a recovery. |
| `tests/delegated-x-search.test.mjs`, `tests/delegated-conversations.test.mjs`, `tests/research-budget.test.mjs` | Read-only policy, skutečný tok tools s mock providerem, sdílený X cap a cancellation. |
| `tests/run-loop-trace.test.mjs` | Charakterizace smyčky: přesné pořadí StreamEvent událostí a tvar řádků v SQLite pro pět scénářů, zaznamenané před rozkladem `runChatWithAccounts`; každý přesun bloku musí zachovat stejnou stopu. |
| `tests/run-loop-state.test.mjs`, `tests/run-loop-dispatch.test.mjs`, `tests/run-loop-completion.test.mjs` | Jednotkové testy vytažených modulů: statistiky a rozpočet, matice recovery guardů, jedno volání nástroje včetně odmítnutí a Stop, detektor opakování a stagnace, brány finální odpovědi a kontrola při Continue. |

Tyto automatizované testy mají izolované profily a většinou mockované providery. Jsou důkazem konkrétních invariantů, nikoli náhradou za skutečné úlohy na cílovém modelu a platformě.
