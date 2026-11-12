# Stav implementace orchestrátora — 22. 9. 2026

Tento dokument popisuje pracovní větev `fix/handoff-continuation`, lokální
implementační commit `7799aa3` a kandidát `1.0.4-rc.1`. Navazuje na
[vyhodnocení review](ARCHITECTURE-REVIEW-DECISIONS.md). Neznamená, že jsou hotové
všechny přijaté požadavky, že už proběhlo vydání, ani že deterministické testy
prokazují spolehlivost konkrétního modelu. Uživatel nyní povolil lokální instalátor;
jeho vytvoření, instalace a výsledek živého ověření se evidují zvlášť. Git publish
není součástí tohoto dokumentu.

## Co je skutečně implementované

### Trvalý cíl a jednotlivé pokusy

[taskSchema.ts](../../lib/storage/taskSchema.ts) přidává aditivní, opakovatelnou migraci:
`agent_tasks`, `task_attempts`, `task_events`, `task_contracts`, `task_usage`
a `task_approvals`. Staré zprávy a poznámky se nepřepisují. Stavové tabulky jsou
autoritou; události jsou audit. Nejde o plný event sourcing ani o mechanismus
pro automatické opakování externích akcí.

[taskCoordinator.ts](../../lib/team/taskCoordinator.ts), `bindRunToTask`, vytváří jednu
pracovní identitu nad runy. Explicitní Continue vytvoří nový pokus s vazbou na
předchůdce a stejným kořenem. Delegovaný run dostává `parent_run_id` a sdílí kořen
rodiče. Nové běžné zadání, které není Continue, dostává nový kořen. Identita vzniká
už v `beginRun`; současná implementace ji vytváří také pro jednoduchý chat.

`taskTransaction` používá krátké synchronní SQLite transakce a při vnoření
savepoint. Číslo události přiděluje atomická změna čítače. Unikátní index brání
dvěma aktivním pokusům stejné pracovní větve. `finishRun` a `finishTaskAttempt`
mění jen běžící pokus: pozdní callback nepřepíše jeho již terminální výsledek.
Výsledek workeru sám neukončuje rodičovský cíl.

Čtení `taskContext` nad legacy runem bez vazby vrací `null`; otevření starého
receiptu nevytváří zpětně domnělý task graph. Teprve explicitní Continue může
připojit bezprostředního legacy předchůdce a importovat jeho známý počet kol.
Historická čísla kol nejsou přesným počtem jeho transportních retry ani pomocných
služeb; úplná spotřeba před zavedením ledgeru se zpětně nedopočítává.

### Odpovědný bot, handoff a Continue

`recordTaskHandoff` mění odpovědného bota a zapíše audit do jedné transakce.
[runLoopHandoff.ts](../../lib/agent/runLoopHandoff.ts) ho volá až po souhlasu, kontrole přístupu a přípravě
cílového modelu. Handoff zachovává run, kořen úlohy i již spotřebovaný budget.
Nepřidává oprávnění k dalším akcím.

[chat route](../../app/api/chat/route.ts) a [runs.ts](../../lib/agent/runs.ts) při explicitním
Continue použijí uloženého schváleného vlastníka a jeho aktuální konfiguraci.
Opakované Continue se tedy nevrací potichu k původnímu botovi konverzace.
Chybějící vlastník vyvolá vysvětlující chybu; není nahrazen Sparkem ani cloudem.
Nové zadání nadále používá bota zvolené konverzace.

Existující handoff packet v [handoffContext.ts](../../lib/team/handoffContext.ts) nese
cíl, artefakty, důkazy, stav, překážky a další krok odvozené z uložených záznamů.
Guard v [handoffContinuation.ts](../../lib/team/handoffContinuation.ts) zachovává jednu
omezenou opravu známé odpovědi „čekám na schválení předání“, které už schválené je.
Opakovaný takový výrok není completed. Packet ani guard nejsou zárukou, že model
provede správný první krok.

### Kumulativní rozpočet a evidence spotřeby

[taskUsageContext.ts](../../lib/team/taskUsageContext.ts) váže asynchronní práci na run.
`AsyncLocalStorage` a asociace HTTP odpovědí jsou sdílené přes `globalThis`, aby
se neztratily mezi oddělenými serverovými chunky Nextu. Každý worker přepne
vlastní run ID, přesto utrácí společný kořen.

Rezervace počtu požadavků a záznam neznámé spotřeby se uloží atomicky **před
odesláním každého HTTP pokusu**. Pokryté transporty jsou OpenAI kompatibilní chat,
nativní Ollama a Anthropic, `completeText` pro pomocnou inferenci, Jev,
X Search a generování obrázků. Započítávají se i transportní a kompatibilitní
retry. Metadata/discovery a stahování hotového obrázku nejsou další inference.

Výchozí limit nového kořene je 80 požadavků, nastavitelný přes uložené
`task.roundLimit` nebo `SPARK_TASK_MAX_ROUNDS`, v rozsahu 1–1000. Continue,
konzultanti, změna modelu a pomocné požadavky ho nenulují. Vyčerpaný limit blokuje
další dispatch. Existují i samostatné limity délky konkrétního runu, počtu kol,
výstupu a X research; společný request budget je nenahrazuje.

Usage rozlišuje `reported`, `estimated` a `unknown`. Chybějící tokeny zůstávají
`null`, nikoli nula. Současné adaptéry ukládají počty, které skutečně přijaly od
služby; při přerušeném streamu mohou znát pouze část nebo nic. Zrušení před
odesláním nečerpá požadavek, nejistý odeslaný požadavek se nevrací do budgetu.
Volitelné learning po completed může využít zbytek společného rozpočtu, ale
nemůže znovu otevřít dokončený pokus ani přepsat jeho výsledek.

Do ledgeru se nekopírují prompty, obsah emailů, API klíče, URL endpointů ani těla
odpovědí. Obsahuje identifikaci runu, účel, ID endpointu, model, dostupné tokeny
a stručnou klasifikaci transportní chyby. Nejde o finanční účetnictví: nejsou zde
ceny, měny a verzované sazebníky. Jediný X request může uvnitř služby spustit
více placených hledání; jejich přesný maximální účet harness neprokazuje.
Ruční review neuloženého schedule mimo run nemá kořenový budget a ledger mu
nevymýšlí pracovní identitu.

### Souhlasy a neměnnost kritérií

[toolApprovals.ts](../../lib/tools/toolApprovals.ts) uchovává přesnou žádost a její
rozhodnutí. Transakční spotřeba je jednorázová. Vazba zahrnuje pokus, bota,
efektivní model a konfiguraci endpointu, u handoffu také cíl, dostupné Google
granty a u textové mutace aktuální hash souboru nebo jeho nepřítomnost. Změna
souboru nebo cílové connection při čekání zneplatní staré schválení. Ukládá se
hash konfigurace; klíče se do této vazby nekopírují.

Ask a Auto zachovávají dosavadní význam. Odmítnutí coding akce zastaví run;
odmítnutí předání ponechá původního bota a neopravňuje ho požádat znovu o totéž.
Restart neprovede dříve schválenou akci automaticky. Zaniklý pokus zneplatní jeho
nevyřízené souhlasy. Trvalý audit není implementací obnovitelné čekající Promise
nebo automatického navázání schválení po restartu.

`recordTaskContract` ukládá nové neměnné verze s hashem a zdrojovým runem; souběžně
aktualizuje dosavadní projekci v `agent_state`. `markTaskAction` zmrazí kritéria
pro celý kořen včetně Continue. Model nemůže opravu usnadnit zmenšením zkoušky.
Verze kritérií sama nedokazuje, že agent původně navrhl dostatečné kontroly.

### Zápisy a nejisté operace

[toolOperations.ts](../../lib/tools/toolOperations.ts) eviduje intent před podporovanou
mutující operací a vlastníka kanonického workspace. Překrývající se adresáře
nesmí mít různé současné vlastníky. Vlastnictví vzniká až před akcí, takže čistě
čtecí konverzace nezíská předem výhradní zámek.

Výjimka u lokálního file primitive je evidována jako definitive failed. U síťové
nebo shellové operace může být výsledek `outcome_unknown`; neprokázané ukončení
procesu také zachová nejistotu. `executing`/`outcome_unknown` drží zámek i přes
terminální run a blokují automatické opakování stejného intentu. `completed`
operace znamená, že runner vrátil výsledek, nikoli automaticky jeho úspěch.

Při novém pokusu získat zámek se může odstranit opuštěný vlastník pouze tehdy,
když původní run existuje, je terminální a nemá žádnou nejistou operaci. Samotné
stáří, mrtvé PID nebo chybějící run nejsou důkazem bezpečného uvolnění.
[execution.ts](../../lib/agent/execution.ts) uvolňuje prokazatelně ukončené vlastnictví
ve `finally`. Obnova běhů v [db.ts](../../lib/storage/db.ts) nerozbije živého vlastníka jiného
procesu a neprovádí replay.

Smazání konverzace s neznámou operací nyní blokuje jak HTTP route, tak DB
transakce. Evidence a zámek nezůstanou jako neřešitelný anonymní sirotek.
U definitivně ukončené rodiny konverzací se task data smažou přes FK a známá
operation metadata se odstraní explicitně; pracovní soubory se nesmažou.

Tato ochrana není OS sandbox. Workspace zámek neizoluje libovolnou absolutní
cestu v shellu nebo vzdálenou službu, kterou mohou ovlivňovat jiní aktéři.
Provider-specific reconciliation a obecná idempotence externích akcí nejsou
implementované. Windows řízení potomků a explicitní uživatelské řešení
nejistých operací mají vlastní implementaci/ověření; jejich existenci nelze
odvodit pouze z tabulky operations.

### Recovery, kompakce a kontrola výsledku

[runRecovery.ts](../../lib/agent/runRecovery.ts) připravuje návrat k původnímu zadání,
kritériím, chybám a pozorovaným změnám. [runProgress.ts](../../lib/agent/runProgress.ts)
vyhodnocuje opakovaná čtení/výsledky a umožňuje omezenou korekci postupu; nepovažuje
libovolnou změnu plánu za nový důkaz. Instrukce pro recovery se započítávají do
kontextového budgetu. Continue má vlastní pokus a omezené přezkoušení, ne
nekonečnou smyčku skrytých restartů.

[context.ts](../../lib/prompt/assembly.ts) projektuje velké historické výsledky i zápisové
argumenty, přičemž zachovává nové vykonávané argumenty a páry tool call/result.
Originály zůstávají v archivu pro `obs_recall`. Historické argumenty používají
neprůhledný odkaz místo snadno kopírovatelného úryvku kódu.
[historicalArguments.ts](../../lib/prompt/historicalArguments.ts) brání zápisu známého
syntetického obalu archivu do souboru; dovoluje jeho odstranění přes `old_text`.
To není univerzální detektor všech poškození kódu nebo všech podob ellipsy.

[artifactVerification.ts](../../lib/review/artifactVerification.ts) a
[verification.ts](../../lib/review/verification.ts) vážou kontrolu na hash kritérií a
manifest skutečných souborů. Součástí jsou parsování JSON, kompilace klasických
inline skriptů, dekódování podporovaných obrázků a v desktopu izolované načtení
HTML. Menší artefakty se uchovávají jako neměnné kopie v SQLite, větší jen jako
hash a velikost. Meze uchování: nejvýše 2 MiB na soubor a 16 MiB na jeden průchod.
Externí změna souboru zneplatní aktuálnost předchozího ověření.

Syntaxe, existence a načtení stránky bez JS chyb **neprokazují požadované
chování**. Funkční kontrakt musí ověřit relevantní vlastnosti. Kontrolovaný
manifest pokrývá explicitní file checks a známé výstupy file/image nástrojů;
není úplným snapshotem všeho, co mohl libovolný shell nebo MCP změnit. Dva hashe
kolem mutable souboru nejsou atomická izolace od cizího OS procesu.

Při auditu 22. 9. byl doložen a opraven případ, kdy první `write_file` bez
kontraktu vytvořil neplatný inline JSON v HTML a následná odpověď skončila
`completed` s `verification=null`. Dokončovací guard nyní spustí nezávislé
kontroly podporovaných výstupů i bez kontraktu, stejnou cestou `executeTool`
a se stejnými pravidly souhlasů. Nevymýšlí dodatečný kontrakt. `saveVerification`
uloží výsledek také tehdy, když ještě neexistoval řádek `agent_state`.
Bez kontraktu se soubory vybírají z pokusů stejného kořene a konverzace:
explicitní Continue zahrne dřívější výstup, nový nesouvisející textový úkol ne.

Čtyři nové regrese ověřily odmítnutí poškozeného HTML, opravu JSON s aktuálním
manifestem, nezměněné dokončení nového textového úkolu a kontrolu staršího
výstupu při explicitním Continue. Používají skutečné dočasné soubory a řízené
provider odpovědi, nikoli živý model. Společně s recovery, handoff a budget
regresemi prošlo 25/25 testů a TypeScript. Jde o syntaktickou kontrolu známých
podporovaných artefaktů; nenahrazuje funkční acceptance ani nevynucuje kontrolu
libovolného souboru změněného shellem.

## Přijaté review: implementováno, částečně, odloženo

| Doporučení | Stav v tomto kandidátu | Zbývající mez |
| --- | --- | --- |
| RootTask a samostatné WorkAttempt | Implementovaný kořen, immutable terminální pokusy, explicitní Continue a rodičovské vazby. | WorkItem je zatím omezená pracovní větev konverzace; není obecný DAG závislostí. |
| Neměnné kontrakty a evidence | Verzované kontrakty, zákaz jejich změny po akci, hash manifestu a omezené kopie souborů. | Původ kritérií je agent-proposed; nejsou automaticky uživatelsky schválené ani úplné funkční specifikace. |
| Strukturovaný handoff/RecoveryPacket | Uložená evidence napájí kontext a explicitní Continue; schválený vlastník přežije pokračování. | Stále jde o prompt/model loop, ne o nový obecný WorkItem protokol s typed výsledky pro každou roli. |
| Single writer a durable operations | Kanonické překryvy, intent, nejistý výsledek, konzervativní retention. | Žádný paralelní zápis specialistů, úplné OS oddělení ani obecný externí exactly-once. |
| Durable approvals | Přesná žádost, jednorázové rozhodnutí, kontrola identity/configuration/hash/grantů. | Není samostatný monotónní `grantRevision`; porovnává se skutečný dostupný grant set. Restart čekající akci neobnoví. |
| Cumulative budget | Atomická rezervace actual HTTP pokusů všech uvedených inference transportů, Continue/children/auxiliary. | Není finanční ledger, sazebník ani exaktní cena skrytých provider subcalls. |
| Datová provenance | Zůstává Google-account provenance a kontrola bot/parent/schedule grantů včetně odvozené historie. | Není univerzální klasifikace souborů, účelu a recipientů pro všechna data. Shrnutí samo neopravňuje k odtajnění. |
| HTTP perimeter | Vlastní implementace v `proxy.ts`, `lib/httpPerimeter.ts`, `electron/http-session.js`. | Tento lifecycle audit není novým bezpečnostním auditem všech renderer/XSS cest; viz samostatné testy a HTTP-PERIMETER.md. |
| SSE recovery | Stavové API a trvalá task sekvence, UI polluje existující run. | Není plný replay každého tokenového/SSE eventu s deduplikací. |
| Dohled v UI | `TaskOversight` ukazuje serverový kořen, vlastníka, pokusy a společnou spotřebu. | Nejde o skrytého modelového Sparka ani o autonomní druhý řídicí run. |
| Learning | Zdrojové poznámky jsou volitelné až po completed, worker sám neučí, budget je společný. | Není úplný stav accepted/revoked pro každou lesson a kaskádová revokace po vyvrácení celé pracovní větve. |
| Model capability profiles | Aktuální metadata kontextu a limity jednotlivých adapterů se zachovávají. | Není empiricky kalibrovaný capability tier pro každou kombinaci model/runtime/configurace. |

## Co současný Spark orchestrátor není

Spark není další tajně běžící cloudový kontrolor. Konkrétní bot odpovídá na
zadání; server kolem něj vynucuje popsané limity a ukládá stav. Uživatel vidí
předání odpovědnosti a může ho odmítnout. Není implementována obecná plánovací
služba, která sama převádí každý cíl na DAG, rozesílá zapisující specialisty,
slučuje jejich změny, arbitruje všechna tvrzení a automaticky opravuje libovolný
neúspěch. Současná delegace zůstává read-only: nejvýše tři workery na batch,
šest na rodičovský run, osm kol na worker a společný request budget. Rodič čeká
na celou dávku. Worker nemá zápis, shell, další delegaci ani vlastní handoff.

## Důkazy a limity ověření

Konkrétní regresní soubory:

- [task-lifecycle.test.mjs](../../tests/task-lifecycle.test.mjs): Continue/nový cíl,
  rollback, immutable výsledky a kritéria, sdílený limit, legacy reads, změna
  schvalovaného souboru/connection, opakované Continue přes skutečnou chat route,
  mazání rodiny a FK, známé versus neznámé zámky.
- [task-usage.test.mjs](../../tests/task-usage.test.mjs): skutečné lokální HTTP
  dispatches s řízenými odpověďmi, retry, cap před dispatch, nulová versus chybějící
  usage, Anthropic/Ollama, X/image, pomocná a terminální learning, duplicita
  serverových modulů.
- [task-process-owner.mjs](../../tests/fixtures/task-process-owner.mjs): skutečný
  druhý Node proces a disková SQLite. Živý vlastník přežije recovery; po ukončení
  vlastníka přejde pokus na interrupted a approval na expired, bez replay.
- [task-artifacts.test.mjs](../../tests/task-artifacts.test.mjs) a
  [handoff-continuation.test.mjs](../../tests/handoff-continuation.test.mjs): skutečné
  lokální soubory/bytes a řízené provider sekvence pro chyby, handoff a kontrolu
  důkazů.

Při posledním ověření tohoto podkladu prošlo 25 cílených testů lifecycle,
handoff a delegace po opravách vlastníka/smazání/souhlasu. Dříve prošlo 42
cílených protocol/approval/lifecycle/usage testů a následně 15 testů po změně
cross-chunk účtování. Tato čísla jsou konkrétní běhy v čase, nikoli tvrzení o
finální plné sadě po všech souběžných změnách. Po UPSERTu a auditních opravách
prošel TypeScript a následně 26 testů lifecycle/usage/artifacts. Finální plná sada,
build a instalátor se doplní koordinátorem.

Řízené provider odpovědi jsou deterministické regrese, nikoli skutečné modelové
ověření. Původní živý Qwen stress i jeho Continue zůstávají **neúspěšné**:
velká úloha kompakci skutečně vyvolala, ale zkopírovala syntetický výřez do JSON;
pozdější Continue nedokončilo opravu ani původní acceptance. Nesmí být zpětně
přeznačeno na pass kvůli novému guardu nebo menší úspěšné úloze. Historický
[live report](LIVE-VALIDATION-2026-09-21.md) zůstává zdrojem těchto výsledků.
Nové skutečné recovery/coding testy 22. 9. se evidují samostatně. Skutečně
zabalená aplikace `1.0.4-rc.1`, Windows x64, již prošla následujícím omezeným
live testem přes [ui-packaged-live-code.mjs](../../scripts/ui-packaged-live-code.mjs):

| Běh a místní důkaz | Zjištěný výsledek |
| --- | --- |
| První proof (`tests/.tmp/packaged-live-code-1790030591689/proof.json`, lokální soubor mimo repozitář) | Skutečný Qwen dokončil úlohu za 35,151 s; původních 8 assertions prošlo nezávisle. Celkový driver výsledek zůstal **false**, protože driver neotevřel sbalený detail úlohy. Tento záznam se nepřepisoval. |
| Druhý proof (`tests/.tmp/packaged-live-code-1790030711079/proof.json`, lokální soubor mimo repozitář) | **Pass**. Skutečný `Qwen3.8-27B-UD-Q4_K_M`, 33,854 s samotný run, 5 skutečných požadavků, 6 tool calls, osm nezměněných assertions prošlo i mimo aplikaci. Celkem 68 s včetně kopie/spuštění balíčku a kontrol. |

Balíček v obou případech běžel z kopie mimo checkout, s prázdným izolovaným
profilem a bez fake provideru nebo seedu assistant/tool odpovědí. Použil 32k
kontext, 4096 output budget a vypnuté thinking. Test záměrně vypnul GPU
rendereru; model běžel na samostatném skutečném lokálním runtime. Původní
`orders.json` i `verify.mjs` zachovaly stejné hashe. Byl vytvořen `summarize.mjs`,
app verification prošlo a skutečná app SQLite obsahovala správného vlastníka,
kontrakt, pět usage položek, manifest i ukončené operations bez nejistého výsledku.
Nezávislý Node checker vrátil `{"passed":true,"checks":8}`. Nebyla zaznamenána
žádná page JS chyba ani změna instalovaného profilu.

Druhý driver pozoroval DOM vykresleného TaskOversight během runu i indikátory
pracujícího a dokončeného bota. Přiložené
running PNG (`tests/.tmp/packaged-live-code-1790030711079/oversight-running.png`, lokální soubor mimo repozitář)
a final PNG (`tests/.tmp/packaged-live-code-1790030711079/oversight-final.png`, lokální soubor mimo repozitář)
ukazují indikátory; samy vizuálně nedokládají obsah TaskOversight panelu, protože
první zachytil starší compositor frame a druhý byl nad panelem. Driver byl potom
upraven pro čekání na repaint a scroll k panelu; kvůli této úpravě se další
inference nespouštěla. Lokální proof soubory a profily zůstávají v `tests/.tmp`,
nejsou součástí Git publikace. Tento malý úspěšný test nepřeznačuje původní
velký stress ani jeho Continue na úspěch.

Změny nepřidávají záměrnou závislost na x64. To není důkaz fungování na nativním
Windows ARM64: zde nebyl proveden ARM64 runtime/model/installer smoke. Výběr
architektury v release/runtime kódu a dřívější mockované selektory jsou jiný druh
důkazu než spuštění na ARM zařízení.

### Strukturní kontrola lokálních instalátorů

Finální balíčky `1.0.4-rc.1` prošly skriptem
[audit-release-architecture.mjs](../../scripts/audit-release-architecture.mjs).
Pro x64 odpovídá manifestu všech 17 437 souborů, pro ARM64 všech 17 436.
PE hlavička aplikace a všech deseti dodaných `.node`/`.dll` souborů v každém
balíčku odpovídá jeho architektuře. Verze nativních canvas/sharp balíčků,
SHA-512 archivů z lockfile a skutečně zabalené soubory souhlasí.

Jediná výslovně prověřená výjimka je `resources/elevate.exe`: electron-builder
kopíruje stejný 32bitový NSIS helper do obou variant. Jeho přesný SHA-256
`9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37`
souhlasí s použitou cache nástroje. Není to nativní modul aplikace; instalátor
zůstává per-user s `allowElevation=false`. Výjimka neplatí pro aplikační EXE,
DLL ani Node moduly.

Oba výsledné EXE odpovídají `dist/SHA256SUMS.txt`. Existující 7-Zip 26.03
rozpoznal oba jako NSIS a příkazem `t` ověřil integritu bez extrakce, spuštění
instalace nebo změny profilu. Lokální podrobný záznam je
`tests/.tmp/release-arch-proof.json`. Tyto výsledky **neprokazují nativní běh
na ARM64**; spuštění aplikace a živého modelu má samostatný validační záznam.
