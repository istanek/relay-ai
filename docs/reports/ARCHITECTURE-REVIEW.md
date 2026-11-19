# Relay AI / Spark — architektonický audit k 21. 10. 2026

> **Navazující implementace, 22. 10. 2026:** níže je zachovaný stav před opravami.
> Změny A01–A12, nové společné hranice a zbývající provozní omezení popisuje
> [implementační dokument](ARCHITECTURE-IMPLEMENTATION-2026-10-22.md).
> Výsledky testů jsou v [aktuálním validačním protokolu](ARCHITECTURE-VALIDATION-2026-10-22.md).
>
> Cesty k důkazům (`tests/.tmp/…`, `.release/…`) jmenují soubory počítače, na kterém audit vznikl; v repozitáři nejsou.

**Závěr:** opakované závady mají společné návrhové příčiny. Nejde jen o kvalitu
modelů ani o několik zapomenutých podmínek. Aplikace už má trvalé úkoly,
rozpočty, operation ledger, souhlasy a koordinaci pracovníků, ale jejich
hranice nejsou sjednocené. Přijetí požadavku, zahájení účinku, zrušení,
dokončení a doručení výsledku se rozhodují na více místech podle odlišných
pravidel. Oprava jedné cesty proto nezaručuje správné chování druhé.

Doporučení je **postupná konsolidace řídicí logiky**, ne přepis celé aplikace
a ne přidání dalšího modelu, který bude dohlížet na všechny ostatní. Spark
může být hlavní uživatelský koordinátor. Autoritou životního cyklu musí být
deterministický serverový kód.

Tato část nahrazuje zářijový popis jako přehled současného stavu. Původní
snapshot z 21. 9. je zachován níže jako historický podklad; jeho tvrzení o
chybějících mechanismech nelze automaticky vztahovat na říjnový kód.

## Rozsah, zdroj a síla důkazů

| Položka | Posuzovaný stav |
| --- | --- |
| Zdroj | Pracovní strom C:/Claude/Spark_Chat/sparkai, větev codex/chrome-handoff-2026-10-20, základ dea218f3710f915f1fc97866bdd46df51590f351, včetně lokálních změn |
| Manifest | 2.2.0-preview.1 |
| Poslední lokální sestavení | .release/stop-cancelled-image-2026-10-21/.next-check, BUILD_ID TgEnbovkwu3w-VhXsKmfv |
| Metoda | Čtení rozhodujících cest a jejich volajících, tři paralelní dílčí audity, následná kontrola dosažitelnosti a závažnosti; izolované běhy nad skutečnou SQLite a soubory |
| Živý produktový test navazující opravy | Skutečný Electron, GLM a nakonfigurovaná obrazová služba; podrobnosti v [runtime protokolu](WORKSPACE-ROUTING-VALIDATION-2026-10-21.md) |
| Omezení | Nejde o kontrolu každého řádku všech modulů, penetrační test ani nové živé ověření každé integrace. Google, X a všechny lokální modely nebyly v tomto auditu znovu volány. Nativní ARM64 nebylo na tomto počítači spuštěno. |
| Změny během auditu | Dokumentace a izolované diagnostické reproduktory. Níže navržená přestavba není implementovaná. Žádný nový instalátor, push ani merge. |

Používám tři druhy důkazu:

- **Běh:** příslušný mechanismus byl skutečně vykonán. U lokálních reproduktorů
  nepředstírám volání modelu nebo vzdáleného provideru.
- **Kód:** existuje konkrétní cesta a podmínka selhání ve zdroji, ale nebyla
  nově vyvolána v živém UI.
- **Riziko:** návrh dovoluje problém za dalších podmínek; nejde o prokázanou
  příčinu uživatelova současného incidentu.

P1 znamená přednostní opravu kvůli ztrátě přijatého záměru, blokování práce
nebo nesplnění požadavku na smazání. P2 znamená důležitou následnou opravu
spolehlivosti. Označení nevyjadřuje pravděpodobnost zneužití bezpečnostní chyby.

## Jak aplikace skutečně funguje

Desktop spouští Next server přímo importem do hlavního procesu Electronu
([electron/main.js](../../electron/main.js), ř. 294–314). Renderer je samostatný
Chromium proces; shell, MCP a llama-server mohou být další procesy. Níže
jsou logické vrstvy, nikoli samostatné síťové služby:

~~~mermaid
flowchart TD
  U[Uživatel] --> UI[Hlavní UI nebo Fixer]
  UI --> API[HTTP příkazy a SSE pozorování]
  API --> RUN[beginRun a executeRun]
  RUN --> LOOP[Modelový run loop]
  LOOP --> POLICY[Oprávnění a souhlasy]
  POLICY --> OPS[Operation ledger a workspace owner]
  OPS --> TOOLS[Soubory, shell, browser, služby]
  LOOP --> TEAM[Handoff, research workers, coding workers]
  TEAM --> LOOP
  RUN --> RESULT[Verification, receipt, artefakty]
  RESULT --> UI
  RUN --> MEM[Journal, learning, Obsidian]
  RUN <--> DB[(SQLite)]
  OPS <--> DB
  TEAM <--> DB
  API <--> RAM[Procesové mapy: aktivní běhy a fronty]
~~~

Důležité entity už existují:

| Entita | Úloha a současná hranice |
| --- | --- |
| Bot | Profil, model, instrukce, oprávnění a paměť. Není izolovaným OS účtem. |
| Conversation | Historie a uživatelský kontext. Není totožná s jedním pracovním cílem. |
| Agent task | Kořen práce se společným budgetem a kontraktem. Explicitní Continue připojí další pokus; běžná nová zpráva zakládá nový kořen. |
| Run / attempt | Konkrétní spuštění. SQLite uchovává stav; živý AbortController a část koordinace žijí v procesu. |
| Tool operation | Evidence akce a jejího výsledku. Současná klasifikace zároveň ovlivňuje držení workspace i možnost mazání. |
| Contract / verification | Co se má ověřit a jak dopadly konkrétní kontroly. Síla výsledku závisí na kvalitě a úplnosti těchto kontrol. |
| Receipt / artifact | Záznam výsledku a výstupy pro uživatele. Doručení artefaktu není jednotnou podmínkou dokončení každého typu úkolu. |

Zdroje: [taskSchema.ts](../../lib/storage/taskSchema.ts),
[taskCoordinator.ts](../../lib/team/taskCoordinator.ts), [runs.ts](../../lib/agent/runs.ts),
[execution.ts](../../lib/agent/execution.ts), [toolOperations.ts](../../lib/tools/toolOperations.ts).

Handoff mění odpovědného bota uvnitř práce. Research delegation vytváří
omezené konzultanty. Coding orchestration vytváří implementačního pracovníka
a rodičovské review. Jsou to tři různé protokoly. Přímý chat s Miou nemá
automaticky univerzální modelový dohled Sparka. Samotná společná existence
těchto funkcí proto nezaručuje jeden souvislý postup od zadání k výstupu.

## Co je správně a má zůstat

Současný kód je podstatně dál než zářijový snapshot. Znovu zavádět už
existující mechanismy by přidalo další vrstvu rozporů.

- SQLite má omezení aktivních pokusů, transakce a terminální CAS. Pozdní
  callback nemá přepsat již ukončený pokus. Události mají atomickou sekvenci.
- Rozpočet se rezervuje před dispatch a sdílí se mezi rodičem, workers a
  explicitním Continue. Chybějící usage se neprezentuje jako nula.
- Souhlasy mají trvalou identitu a vazbu na akci, pokus a relevantní
  konfiguraci. Obnovení aplikace není automatickým souhlasem k opakování akce.
- Produkční HTTP vstup už má session autentizaci, loopback/Host/Origin
  kontroly a přehled povolených routes. Starší tvrzení „localhost bez auth“
  by dnes bylo nepravdivé: [httpPerimeter.ts](../../lib/security/httpPerimeter.ts), [proxy.ts](../../proxy.ts).
- Google má per-bot i parent omezení, provenance odvozených dat a aktuální
  kontrolu přístupu. Obecná paměť neukládá obsah chráněné Google historie:
  [googleWorkspacePolicy.ts](../../lib/integrations/googleWorkspacePolicy.ts), [agentMemory.ts](../../lib/memory/agentMemory.ts).
- Desktop používá OS úložiště klíčů a renderer nedostává dešifrovací bridge.
  Diagnostika rozlišuje nedostupné šifrování; shell nadále pracuje s
  oprávněními uživatele, nikoli v univerzálním sandboxu: [secretStore.ts](../../lib/security/secretStore.ts).
- Konfliktní zápisy používají kontrolu aktuálního obsahu; HTML má cestu pro
  vytvoření verze vedle originálu. Neřešit tyto konflikty slepým přepsáním.
- Nová image cancellation správně odděluje ukončenou lokální práci od
  nejistého vzdáleného výsledku. Optional learning už nemusí blokovat další prompt.
- Release stage eviduje zdroj a hashe. Preview není automaticky vydaný
  instalátor: [prepare-release-stage.mjs](../../scripts/prepare-release-stage.mjs).

## Doložené mezery a jejich systémové příčiny

### A01 — Neznámý výsledek služby může neprávem držet lokální workspace

**P1 · prokázáno skutečným během produkčních funkcí nad SQLite.**

V [imageGeneration.ts](../../lib/tools/imageGeneration.ts), ř. 36–38, se nastaví fáze
dispatch ještě před rezervací task budgetu v modelovém transportu.
[toolOperations.ts](../../lib/tools/toolOperations.ts), ř. 240–246, pak většinu
ne-cancel chyb image operace klasifikuje jako outcome_unknown. Patří sem
i vyčerpaný budget před síťovým požadavkem a některá jednoznačná HTTP odmítnutí.

Reproduktor spustil executeTool, skutečný pokus o rezervaci budgetu a produkční DELETE.
Výsledek: TaskBudgetError, **0 transport requests, 0 task_usage řádků,
1 ponechaný owner a DELETE 409**. Předem byl připraven pouze vyčerpaný
budget; provider nebyl nahrazen falešnou odpovědí.
Proof (`tests/.tmp/audit-image-admission-1792610754521/proof.json`).
V běhu byla potvrzena varianta s vyčerpaným budgetem. HTTP odmítnutí jsou
závěr ze zdroje; v tomto auditu nebyla vyvolána.

Důsledek: akce, která se vůbec nemohla odeslat, může zanechat workspace
rezervovaný a blokovat pokračování nebo smazání. Nová oprava uživatelského
Stop řeší jednu větev, nikoli tuto celou klasifikaci.

Příčina je společná pro více incidentů: zaměňují se tři různé informace —
zda ještě může zapisovat lokální kód, zda vzdálená služba něco provedla
a zda lze bezpečně opakovat požadavek.

**Náprava:** typovaný výsledek transportu a operace:
not_dispatched / rejected / dispatched_unknown / succeeded, nezávisle na
local_execution_settled a retry policy. Writer se řídí možností lokálního
zápisu, ne samotnou nejistotou ceny či vzdáleného výsledku. Rozpoznání chyby
nesmí stát na textu hlášky nebo speciální výjimce pro jeden provider.

### A02 — Aplikace potvrzuje zprávy, jejichž jediná kopie je v RAM

**P1 · kód.**

[steering.ts](../../lib/agent/steering.ts), ř. 12–18, ukládá queue do procesové Map.
[Queue API](../../app/api/chat/queue/route.ts), ř. 21, přijetí potvrdí; UI může
vyprázdnit composer. Trvalá user message vznikne až později v run loopu.
Navíc claimLeftovers na ř. 67–72 položky odstraní před potvrzením klienta.

Pád po přijetí nebo ztráta odpovědi při claim může znamenat ztracené zadání.
Nejde o limit modelu. Neexistuje durable command, ke kterému by se klient
mohl po restartu vrátit.

Podobná mezera je u [POST chat](../../app/api/chat/route.ts), ř. 37 a 69:
ochrana jednoho aktivního běhu není deduplikací požadavku po jeho dokončení.
Protokol neobsahuje klientské command ID. Netvrdím, že UI nyní automaticky
opakuje POST; chybí možnost spolehlivě zjistit výsledek nejasně přijatého sendu.

**Náprava:** durable inbox s command ID, hashem payloadu a vazbou na chat.
Potvrdit přijetí až po commitu. Převzetí do historie provést atomicky;
opakovaný claim nesmí odstranit poslední kopii. Stop ponechá nepřevzaté
položky jako retained, bez automatického spuštění.

### A03 — Stop není trvalý příkaz a může prohrát závod s finalizací

**P2 · kód; poslední živý image Stop test tuto jinou časovou mezeru nevyvolal.**

[runs.ts](../../lib/agent/runs.ts), ř. 80–85, pouze abortuje controller.
[execution.ts](../../lib/agent/execution.ts), ř. 53–68, zkontroluje abort, vybere
terminal outcome, pak čeká na closeBrowserSession a bez nové kontroly
zavolá finishRun. Browser close může čekat až pět sekund
([browserTool.ts](../../lib/integrations/browserTool.ts), ř. 179–184).

Stop během tohoto čekání může být přijat, ale uložený výsledek zůstane
completed. Nový runStop helper správně chrání automatické pokračování
v původním UI; tato lokální ochrana nenahrazuje serverový záznam záměru.

**Náprava:** uložený cancel intent a jedna finalizační funkce. Od přijetí
Stop se nespustí další akce ani follow-up. Cleanup dál prokazatelně ukončí
vlastněné lokální procesy; až potom se zveřejní settled stav. Vzdálené
dokončení zrušené generace není důvodem čekat na potvrzení od uživatele.
Již provedené vnější účinky Stop nezmění zpětně na neprovedené.

### A04 — Odmítnutá akce přesto nevratně změní význam úkolu

**P2 · prokázáno skutečnou SQLite a soubory.**

[tools.ts](../../lib/tools/tools.ts), ř. 471, zavolá markTaskAction a zneplatní
verification dřív, než [toolOperations.ts](../../lib/tools/toolOperations.ts),
ř. 215, přijme writer. Workspace busy tedy znamená nula operací a nula
zápisů, ale actionsStarted=true. Následné zadání kontraktu je již frozen
([taskCoordinator.ts](../../lib/team/taskCoordinator.ts), ř. 183).

To vysvětluje, proč se běh může dostat do slepé uličky i po „bezpečném“
odmítnutí. Ochrana neměnných kritérií je správná, okamžik její aktivace nikoli.

**Náprava:** admission je konkrétní transakční hranice: kontrola záměru,
oprávnění a writeru, zápis operation intent a zmrazení příslušného kontraktu.
Pouhý pokus modelu o nástroj se za zahájenou práci nepovažuje.

### A05 — Smazání může ztratit výslovný požadavek na odstranění ze záloh

**P1 · kód; jde o selhání mezi kroky, nikoli tvrzení o nastalém úniku dat.**

[DELETE route](../../app/api/conversations/[id]/route.ts), ř. 171–200,
správně zachytí rodinu chatů před smazáním. Potom commitne DB delete,
provede souborové projekce journalů/paměti a teprve následně uloží backup
removal request. Pád procesu nebo chyba exportu mezi tím ztratí dosud
neuložený záměr. Opakovaný delete už smazanou rodinu z DB neobnoví.

[dbBackup.ts](../../lib/storage/dbBackup.ts), ř. 163–167, navíc při chybě uložení
pending request vrací null; route může vrátit ok bez naplánovaného backup
jobu. Jakmile je požadavek úspěšně uložen, retry mechanismus existuje.

**Náprava:** deletion intent s rodinou a volbami forget/backups uložit
ve stejné transakci jako smazání. Souborové projekce a zálohy dělat
opakovatelně z outboxu. UI rozliší smazanou historii a zbývající backup cleanup,
aniž by uživatel musel podruhé zadávat původní záměr.

### A06 — „Mia implementuje, Spark kontroluje“ je částečně pouze instrukce

**P2 · prokázáno skutečným zápisem přes PowerShell.**

[codingOrchestrationState.ts](../../lib/team/codingOrchestrationState.ts), ř. 90,
zakazuje implementaci rodičem i přes shell. Guard v [tools.ts](../../lib/tools/tools.ts),
ř. 338, však odmítá jen write_file/edit_file; run_command na ř. 717
umožňuje tentýž obsah zapsat.

Reproduktor doložil odmítnutý parent write_file a úspěšný parent shell
zápis bez workeru. To nedokazuje, že přesně tato cesta způsobila konkrétní
starší coffee run, ale dokazuje nevynucenou deklarovanou hranici.

**Náprava:** rozhodnout skutečné pravomoci koordinátora. Pro uživatelem
požadovaný režim oddělit implementační schopnosti od spouštění konkrétních
kontrol. Kontrola s libovolným shell příkazem je obecná vykonávací schopnost;
regex rozpoznávající „zápisové příkazy“ z ní neudělá spolehlivý read-only nástroj.
Review musí mít vazbu na worker a konkrétní verzi jeho artefaktů.

### A07 — Úspěšná kontrola a doručený výstup nejsou jeden závazek

**P2 · kód.**

[artifactVerification.ts](../../lib/review/artifactVerification.ts), ř. 18–37,
odvozuje artefakty z konkrétních file checks a výsledků pojmenovaných
file/image tools. HTML vytvořené shellem s čistě command kontraktem může
zůstat mimo manifest. [verification.ts](../../lib/review/verification.ts),
ř. 81–85 a 131, může takové příkazy vyhodnotit jako úspěšné s prázdným
seznamem artefaktů. Website/Open odkaz potřebuje právě důkaz artefaktu
([chatTurns.ts](../../lib/client/chatTurns.ts), ř. 57–75).

Existující oprava doručení ověřeného HTML je správná, ale nezaručuje zachycení
každého způsobu jeho vytvoření. Nula console errors také neprokazuje, že
stránka splnila zadání, že animace běží nebo že vůbec vznikl požadovaný web.

**Náprava:** definice výstupu jako součást úkolu. U webu povinný entrypoint,
soubory, hash, provedené funkční kontroly a způsob otevření. Shell/build musí
umět výstup zaregistrovat; ověřovač jej nezávisle zkontroluje. Dokončení
artefaktového úkolu vyžaduje i doručení přes platnou artifact referenci.
U obyčejné odpovědi žádný soubor povinný není.

### A08 — Pozdější úspěch stejného nástroje maskuje jiné selhání

**P2 · kód.**

[receipts.ts](../../lib/storage/receipts.ts), ř. 53, označí všechny předchozí chyby
stejného tool name jako recovered, když má pozdější záznam téhož nástroje
state=done. Kód ani nekontroluje, zda tento záznam neobsahuje neúspěšný výsledek.
Úspěšné čtení souboru B však neřeší selhání souboru A; odpověď z jiného
účtu neřeší původní nedostupný účet.

**Náprava:** failure/operation identity a explicitní resolves vztah.
Stejné jméno nástroje není důkaz nápravy. Receipt musí být projekcí důkazů,
ne heuristikou, která uhladí průběh běhu.

### A09 — Čekání na člověka drží kapacitu celého scheduleru

**P2 · kód.**

[scheduledTasks.ts](../../lib/team/scheduledTasks.ts), ř. 95, serializuje scheduled
runs. [runs.ts](../../lib/agent/runs.ts), ř. 70, pozastaví timeout během approval.
Patnáctiminutový guard v [toolApprovals.ts](../../lib/tools/toolApprovals.ts),
ř. 235, se vztahuje na konkrétní unattended untrusted-content větev,
nikoli na běžný Ask zápis/příkaz. Expires v DB samo čekající promise neukončí.

Jeden zapomenutý Ask tak může neomezeně odsunout jiné schedules.

**Náprava:** explicitní waiting_for_approval s politikou expirace pro
neobsluhované úlohy. Čekání není aktivní výpočet. Uvolnit plánovací kapacitu
pro nezávislé úlohy; zachovat jen prostředky skutečně potřebné k bezpečnému
pokračování. Nepovolovat automaticky odmítnutou nebo expirovanou akci.

### A10 — Konec spojení se může tvářit jako konec práce

**P2 · kód, navíc omezený reproduktor reduceru.**

V [page.tsx](../../app/page.tsx), ř. 1116–1137, finally po streamu nejprve
označí runFinished a potom jednou obnoví snapshot. Pokud obnova selže,
running zůstane false; periodický observer na ř. 1357 závisí na running.
Server může dál pracovat, zatímco UI nabídne nový send a teprve 409 odhalí rozpor.

Dále polled v [chatView.ts](../../lib/client/chatView.ts), ř. 199–205, zachová starý
runId i při snapshotu s jiným aktivním během. Čistý reducer to reprodukuje;
[test ř. 142](../../tests/chat-view.test.mjs) tuto vlastnost dokonce očekává.
Běžnou cestu ke dvěma takto zaměněným běhům v současném jednom okně jsme
nedoložili: Electron má single-instance lock a workers/schedules jiné chaty.
Je to latentní porušení invariantu, ne prokázaná příčina uživatelova incidentu.

**Náprava:** transportní connected/reconnecting/offline oddělit od stavu
běhu. EOF bez terminálního serverového výsledku neznamená dokončení.
Autoritativní snapshot obsahuje aktuální run ID a revizi; všechny ovladače
se vážou na stejný pokus. Obnova pokračuje s backoffem.

### A11 — Sdílený produkt má několik různých klientských životních cyklů

**P2 · kód.**

Queue cesta [page.tsx](../../app/page.tsx), ř. 1273–1284, po pozdní chybě
používá setDraft(text) a po odpovědi mění globální queued bez stejné
navigation ochrany jako jiné cesty. Novější rozepsaný text nebo přechod
do druhého chatu tak nejsou všude izolované.

[portable/page.tsx](../../app/portable/page.tsx), ř. 294–298, stále vytváří
turnFailed pro každou chybu včetně nepřijatého sendu/409 a prostě obnovuje
starý draft. Opravená logika hlavního UI se sem automaticky nepřenese.

**Náprava:** společný conversation controller pro send, observe, queue,
cancel a recover. Klíčem každého pending výsledku je conversation/run/command.
Obě rozhraní mohou mít jiné ovládání a oprávnění, ale stejný protokol přijetí.
Draft se mění jen vůči snapshotu, který konkrétní operace skutečně odeslala.

### A12 — Zbývající návrhové dluhy vyžadují cílené ověření

Tyto body nejsou prezentované jako další právě reprodukované incidenty:

- **P2, identita vlastníka:** [db.ts](../../lib/storage/db.ts), ř. 382, rozpoznává
  živý proces podle PID. Po jeho znovupoužití jiným procesem může vzniknout
  falešný živý owner. Potřebná je identita instance a generation/fencing;
  PID reuse zde nebylo vyvoláno.
- **P2, nastavení:** [AgentSettings.tsx](../../app/AgentSettings.tsx), ř. 153–164,
  a [AccountsSettings.tsx](../../app/AccountsSettings.tsx), ř. 54–75, nemají
  obecné resource revision/If-Match. Aktuální editor i některé autosave cesty
  už souběh omezují; rollback grantů v běžném jednom okně jsme nedoložili.
  API má dostat změnový PATCH a CAS před rozšiřováním počtu klientů.
  Samostatně [settings route](../../app/api/agent-settings/route.ts), ř. 79–85,
  ukládá config/secret soubory před DB; částečné selhání potřebuje zotavení.
- **Konfigurace versus revokace:** profil je záměrně snapshot na začátku
  běhu a UI říká „Changes apply to new runs“. To samo není chyba.
  Bezpečnostní odebrání přístupu musí mít odlišný, aktuálně vynucený význam;
  Google/computer už takové kontroly mají. Nerozšiřovat snapshotové chování
  bez rozmyslu na nové bezpečnostní granty.
- **Výkon a dostupnost:** Next/harness sdílí main proces Electronu;
  synchronní SQLite, filesystem a journal backfill mohou zdržet i řízení
  okna. Jde o architektonické riziko, ne důkaz příčiny posledního zamrznutí.
  Nejprve měřit event-loop lag a trvání fází; teprve podle měření přesunout
  dlouhé úlohy nebo runtime do odděleného procesu. Samotné rozdělení procesů
  neopraví chybnou klasifikaci operací.

## Lokální modely, kontext a paměť

Tyto oblasti nejsou automaticky příčinou každého selhání runu. Je důležité
rozlišit jejich samostatné smlouvy a nepřepisovat stav jedné podle druhé.

**Lokální model:** stažený GGUF, běžící proces, připravené API, správný model
a zaregistrovaná connection jsou různé stavy. Současný
[localModels.ts](../../lib/models/localModels.ts), ř. 602–625, čeká na odpověď se správným
modelem a živý PID; není správné ho nadále popisovat jako pouhý spawn bez
readiness. [localModelConnection.ts](../../lib/models/localModelConnection.ts), ř. 49–78,
zajišťuje connection a umí přiznat, že její uložení selhalo.
[nativeRuntime.ts](../../lib/models/nativeRuntime.ts), ř. 19–25 a 57–77, vybírá Windows
x64/ARM64 variantu. Nativní podpora v kódu ale nenahrazuje spuštění na ARM64.

Doporučený produktový invariant: „Ready“ je readiness konkrétního modelu
na konkrétním endpointu, ne jen existence souboru nebo executable. Diagnostika
má rozlišit chybu architektury, chybějící DLL, nepodporovaný GGUF, nedostatek
paměti, pomalé načítání a neuloženou connection. Stejný endpoint pak musí
použít picker i skutečný chat. Tento audit nepřináší nový živý Qwen výsledek.

**Kontext a obrázky:** request budget není tokenový kontext a odhad tokenů
není přesná vlastnost všech providerů. Navíc upload v
[extract.ts](../../lib/prompt/extract.ts), ř. 166, předává původní image bytes, zatímco
tool image evidence v [imageEvidence.ts](../../lib/tools/imageEvidence.ts) má limit
pixelů a převod na menší reprezentaci. [context.ts](../../lib/prompt/assembly.ts),
ř. 36, používá omezený odhad obrazu. To je rozdílný kontrakt, nikoli nově
prokázané odmítnutí konkrétního provideru. Zachovat originál pro uživatele,
normalizovat oddělenou modelovou reprezentaci a ověřit ji na podporovaných
transportech. Výstup mimo limit musí vést k řízenému pokračování nebo
srozumitelné překážce, nikoli k neomezenému retry.

**Paměť a Obsidian:** per-bot notes i task journals už existují. Další
„learning engine“ proto není první chybějící část. Historie eviduje i
selhání; learned note je hypotéza se zdrojem a časem, ne potvrzený fakt.
[agentMemory.ts](../../lib/memory/agentMemory.ts), ř. 202–229, ukládá DB journal a
souborové kopie; optional learning je oddělené v [learning.ts](../../lib/memory/learning.ts).
Tyto projekce mají být obnovitelné z autoritativních dat, ideálně přes
outbox, aby selhání zápisu do souboru nezměnilo výsledek uživatelského úkolu.
Vlastní nastavení vaultu ani skutečný Obsidian export nebyly v tomto auditu
znovu měněny či živě ověřovány.

**Integrace:** připojený Google účet a povolený Gmail pro konkrétního bota
jsou odlišné podmínky. Generic MCP listing není zdroj pravdy o vestavěných
Google tools; dnešní instrukce v googleWorkspacePolicy to výslovně rozlišují.
Stejný přehled dostupných schopností má krmit prompt, UI i runtime admission.
U MCP, browseru, souborů a cloudových služeb se liší účinky a možnost zrušení:
nelze je všechny bezpečně vměstnat do jedné hodnoty outcome_unknown.

## Proč stále vzniká další podobná chyba

Nálezy se seskupují do pěti příčin:

| Příčina | Typické důsledky |
| --- | --- |
| Chybí jedna hranice přijetí příkazu/akce | RAM queue, nejasný retry sendu, frozen kontrakt po odmítnutí |
| Stav akce míchá lokální životnost a vzdálenou nejistotu | Workspace locked po bezpečném lokálním ukončení, zbytečná ruční review |
| Autorita je rozdělená mezi DB, Map, stream a UI | Stop versus finalization, odpojený observer, rozdílné hlavní UI/Fixer |
| Politika se váže na názvy tools místo skutečných schopností | Shell obejde worker-only implementaci, shell výstup obejde manifest |
| Dokončení, důkaz a doručení nejsou jednotný kontrakt | „Hotovo“ bez otevřitelného webu, falešně recovered chyba, zavádějící receipt |

Počet guardů nebo rozdělení velkého souboru do menších modulů tyto příčiny
samo neřeší. Každá hranice potřebuje jednu autoritu, jasné chování při chybě
a test přechodu mezi stavy. Předchozí lokální opravy řešily skutečné chyby,
ale ne všechny zavedly stejné pravidlo napříč všemi cestami.

## Spark, Mia a Jev: doporučená dělba odpovědnosti

**Spark jako hlavní kontakt dává smysl. Spark jako další model nad každým
stisknutím Stop nedává smysl.**

| Vrstva | Odpovědnost |
| --- | --- |
| Serverový koordinátor | Přijímá příkazy, drží stav práce, budget a oprávnění, plánuje, ruší, hlídá writer, přijímá důkazy a doručuje výsledek. Funguje i bez Jeva. |
| Spark | Rozumí širšímu zadání, navrhne dělení práce, vyhodnotí věcné výsledky a odpovídá uživateli, pokud uživatel oslovil Sparka. |
| Mia / Picaso / Elon | Vykonají přidělenou práci s jasným vstupem, povolenými schopnostmi a očekávaným výstupem. |
| Jev | Volitelné doporučení routingu, diagnostika či věcné review v omezeném čase a budgetu. Není druhým vlastníkem úkolu ani náhradou důkazu. |
| UI | Zobrazuje serverový stav a odesílá záměr. Nerozhoduje samo, zda práce skutečně skončila nebo zda se smí znovu provést vnější akce. |

Uživatel může psát Sparkovi i přímo Mie. Přímé zadání Mie nemá vynucovat
placené přeposlání přes model Sparka; běží pod stejným serverovým dohledem.
Pokud jsou potřeba jiní specialisté, koordinace zachová původního respondera
nebo provede srozumitelný handoff podle zvolené politiky.

U úkolu „brand kávy + grafika + WebGL web“ má vzniknout přehled práce:
zadání a vizuální směr → grafické podklady → implementace webu → funkční
kontroly → předání otevřitelného webu. Závislosti, výsledky a překážky
zůstávají v uložené práci, ne jen v textu plánu modelu.

Jev a lokální routing nesmějí současně přepisovat vlastníka. Jeden resolver
vytvoří jedno doporučení nebo použije omezený fallback; server přijme jednu
verzi rozhodnutí. Poslední prošetřená prodleva 8,602 s byla current-model
routing při vypnutém Jevu, nikoli důkaz konfliktu dvou routerů. Dnešní 25s
deadline a Cancel jsou zlepšení odezvy; nepředstavují obecný workflow engine.

Limity se musí vysvětlovat odděleně: počet requestů celé práce, kontext modelu,
maximální výstup, čas pokusu a limity konkrétní služby. Zvýšení request limitu
neopraví zahlcený kontext ani neplatný Google grant. Koordinátor má před
vyčerpáním ponechat prostor pro předání dosavadního výsledku a popis překážky,
nikoli spustit další worker a následně tvrdit, že úkol dokončil.
Sdílený task budget je počet požadavků, nikoli univerzální tokenový či finanční
strop. Startup Jev posouzení může být záměrně mimo task budget
([typeSafe.ts](../../lib/review/typesafe.ts), ř. 287); routing má samostatnou omezenou
evidenci ([routingModelUsage.ts](../../lib/team/routingModelUsage.ts)).

## Cílové invarianty

Není nutný kompletní event sourcing ani nový distribuovaný framework.
SQLite může zůstat autoritou, pokud se příslušné přechody provedou atomicky.

1. HTTP přijetí uživatelského příkazu znamená durable command ID.
2. Stejné ID se stejným tělem nezačne druhý běh; jiné tělo pod stejným ID je konflikt.
3. Odmítnutí před admission nezmrazí kontrakt a nezanechá zahájenou operaci.
4. Nejvýše jeden oprávněný writer v překrývajícím se prostoru, s ověřitelnou identitou.
5. Přijatý Stop zakáže nové dispatch i automatické pokračování daného pokusu.
6. Terminální publikace vychází z cancel intentu a skutečně ukončené lokální práce.
7. Neznámý vzdálený výsledek sám o sobě neznamená živého lokálního writera.
8. Nejasný vnější účinek se automaticky neopakuje bez opory v idempotenci.
9. Ovladače UI, approvals a čas ukazují tentýž aktuální pokus jako server.
10. Dokončený artefaktový úkol má verzi výsledku, odpovídající evidence a doručení.
11. Failure je resolved jen konkrétním důkazem nápravy stejného problému.
12. Požadavek na smazání/backup cleanup přežije pád mezi DB a filesystemem.
13. Čekání na člověka neblokuje neomezeně nesouvisející práci.
14. Změna modelu, předání nebo shrnutí dat nezvětšuje oprávnění.
15. Learning není podmínkou doručení a nepovyšuje neověřené tvrzení na skutečnost.

Prakticky stačí několik společných serverových vstupů: acceptCommand,
admitOperation, requestCancellation, settleOperation, finalizeAttempt
a publishResult. Názvy jsou návrh odpovědností, nikoli požadavek na konkrétní
framework. Každý přechod zapíše stav a auditní událost v jedné transakci;
síť ani filesystem se uvnitř dlouhé DB transakce nečekají.

Pomocné file exporty, journals a backup cleanup dostanou outbox. Síťový
dispatch nemá předstírat „exactly once“ tam, kde provider takový kontrakt
neposkytuje. Command deduplikace chrání lokální přijetí; vzdálené účinky mají
vlastní request identity a pravidla zotavení.

## Co z dřívějších review už je a co ještě chybí

| Návrh Clauda / MoA | Současné vyhodnocení |
| --- | --- |
| Trvalý kořen úkolu a pokusy | Implementováno. Nezakládat konkurenční druhou identitu; doplnit command identity a pravidla přechodů. |
| Atomické události, CAS, immutable contract | Implementovaný základ. A04 ukazuje nesprávnou hranici zmrazení, nikoli úplnou absenci mechanismu. |
| Kumulativní budget před dispatch | Implementováno. A01 ukazuje chybnou interpretaci odmítnutí budgetu jinou vrstvou. |
| Durable operation journal | Implementováno částečně správně. Potřebuje jednotnou taxonomii dispatch/local settlement/remote outcome. |
| Jediný writer | Existuje. Zpřesnit liveness, fencing a vazbu na skutečné lokální účinky. |
| Trvalé souhlasy a HTTP perimeter | Existují; zachovat. Doplnit životní cyklus unattended čekání. |
| Evidence a kontrola artefaktů | Existují, ale nepokrývají stejným způsobem shellové výstupy a doručení. |
| Recovery packet / výsledná zpráva | Existují části v handoff/receipts. Neodstraňují chybějící durable command a neúplnou failure korelaci. |
| Provenance a recipient policy | Google má konkrétní vynucení. Generalizovat uvážlivě při přidávání dalších konektorů, ne tvrdit hotovou univerzální ochranu. |
| Paměť každého bota | Existuje v DB/journalu. Poznámky jsou hypotézy se zdrojem, nikoli trénink vah; file projekce patří do obnovitelného procesu. |
| UI a spolehlivé dokončení | Částečně. Hlavní UI, Fixer, polling a queue potřebují společný command/observer kontrakt. |

Podklady: [rozhodnutí k review](ARCHITECTURE-REVIEW-DECISIONS.md) a
[implementační zpráva z 22. 9.](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md).
Jejich datum a původní rozsah zůstávají důležité.

## Doporučené pořadí práce

| Etapa | Rozsah | Podmínka dokončení |
| --- | --- | --- |
| 1. Stav a účinky | A01, A03, A04: jednotná klasifikace operací, admission, cancel intent a finalization | Žádný pre-dispatch failure nevytvoří falešného writera; Stop ve všech hranicích zabrání novému dispatch a dá konzistentní DB/receipt/UI. |
| 2. Přijatý záměr | A02 a A05: command inbox, deduplikace, durable queue a deletion outbox | Přijatá zpráva ani volba smazání se neztratí po ukončení procesu v kterémkoli z kritických oken. |
| 3. Jednotný klient | A10 a A11: sdílený controller, revision snapshot, reconnect a draft izolace | Hlavní UI i Fixer projdou stejnými kontraktovými scénáři; 409 nevytváří fiktivní failed task. |
| 4. Skutečný tým a výsledek | A06–A08: capability hranice, artifact registry, evidence korelace, doručení | Kombinovaný úkol předá implementaci správnému workerovi a končí otevřitelným, ověřeným výsledkem. |
| 5. Odolnost a provoz | A09/A12: scheduled waiting, process identity, settings revisions, měření blokování | Neobsluhovaný souhlas neucpe scheduler; zotavení nerozhoduje pouze podle PID; konflikty settings jsou viditelné. |

Změny dělat po malých přechodech se společným invariantem, nikoli po
jednotlivých screenshotových symptomech. Migrace má být aditivní; historickým
běhům nevymýšlet chybějící záměry, souhlasy ani úspěšné výsledky. Reálná
neznámá shell/MCP operace se nesmí plošně uvolnit jen podle stáří.

Rozdělení main procesu, větší paralelismus, další modelové review a nové
autonomní funkce mají přijít až po stabilizaci těchto hranic. Jinak násobí
počet možných závodů. Odhad dnů bez návrhu migrací a měření by byl spekulací.

## Jak změny přijímat a testovat

Úspěšný demo prompt je nutný, ale nepostačuje. Kritické chyby vznikají mezi
dvěma úspěšnými kroky. Je potřeba skutečně běžící proces s reálnou DB, filesystemem
a UI, kterému ve správném okamžiku přerušíme spojení nebo ukončíme proces.
To není předem napsaná úspěšná odpověď modelu.

| Scénář | Co musí být prokázáno |
| --- | --- |
| Budget odmítne image před dispatch | Nula síťových dispatch, správný typ chyby, žádný zbylý writer, běžné pokračování/deletion |
| Stop během generace, nástroje i final cleanup | Záměr přežije reload; žádná nová akce/auto-follow-up; lokální procesy jsou ukončené nebo pravdivě evidované |
| Queue HTTP200, pak pád procesu | Přijatý text je po restartu dohledatelný právě jednou |
| Claim proběhne, odpověď se ztratí | Opakované převzetí vrátí stejný nedoručený příkaz; nezmizí poslední kopie |
| Stream vypadne a první snapshot selže | UI znovu naváže, nezamění odpojení za dokončení |
| Pozdní chyba queue při dalším psaní/přepnutí chatu | Novější text i cizí chat zůstanou nezměněné |
| Busy writer odmítne akci | Kontrakt lze před prvním skutečným účinkem stále nastavit; žádná falešná operation |
| Parent implementace přes shell | Deklarovaná role je vynucená všemi cestami, nebo UI pravdivě popisuje širší oprávnění |
| Web vznikne přes souborové tools i shell/build | Obě cesty vytvoří ověřený manifest a fungující Open website po reloadu |
| Chyba A a úspěch B stejného toolu | A zůstane unresolved, pokud neexistuje jeho konkrétní náprava |
| Pád po DB delete před file/backup cleanup | Restart dokončí přesně uložené volby uživatele |
| Schedule čeká na Ask | Další nezávislá práce se spustí podle politiky, případně čekání prokazatelně expiruje |
| Odebrání Google/computer přístupu během práce | Další použití i odvozené předání respektují aktuální zákaz |
| Windows x64 a ARM64 | Stejné lifecycle scénáře, nativní procesy, llama readiness a balíčkové závislosti na skutečné architektuře |

Modelové testy musí odděleně pokrýt GLM/cloud, lokální model a relevantní
externí služby. Žádný počet průchodů nemůže slíbit „už nikdy žádná chyba“.
Smyslem je zaručit deterministické chování aplikace při chybě modelu, služby,
spojení či lokálního procesu a mít důkaz pro každou takovou hranici.

## Co bylo v tomto pokračování opravdu ověřeno

- **Předchozí image Stop oprava:** jeden skutečný image POST, Stop 100 ms po
  pozorovaném odeslání HTTP headers, lokální terminal přibližně 61 ms po kliknutí,
  žádný automatický follow-up, další explicitní prompt odeslaný testem přes UI
  dokončen a chat normálně smazán. Vzdálený výsledek zůstal neznámý; provider
  mohl požadavek dokončit nebo účtovat.
  Proof (`tests/.tmp/live-stop-image-1792610190991/proof.json`).
  Toto není důkaz opravy A01 ani závěrečného cleanup okna A03.
- **Skutečný CMD launcher:** viditelné Electron okno a obnovení stejného
  skrytého okna druhým spuštěním.
  Proof (`.release/stop-cancelled-image-2026-10-21/tests/.tmp/local-launcher-1792610292810/proof.json`).
- **A01:** skutečný produkční tool flow a DELETE nad izolovanou SQLite,
  vyčerpaný budget jako počáteční fixture, nula transportních požadavků,
  outcome_unknown a DELETE 409.
  Proof (`tests/.tmp/audit-image-admission-1792610754521/proof.json`).
- **A04 a A06:** skutečný Electron Node 24.21.0, izolovaná SQLite, skutečné
  soubory a PowerShell. Frozen kontrakt bez operace a parent shell zápis
  reprodukovány; žádné modelové volání. Úspěšný reproduktor znamená
  potvrzení chyb, nikoli jejich opravu.
  Proof (`tests/.tmp/audit-lifecycle-2026-10-21.proof.json`),
  log (`tests/.tmp/audit-lifecycle-2026-10-21.log`).
- **A10 reducer:** omezený test čisté funkce se vstupními stavy. Není označen
  za skutečný dvouoknový uživatelský incident.
- Předchozí opravná sada má native/backend, UI/state, typecheck a build
  důkazy v [runtime protokolu](WORKSPACE-ROUTING-VALIDATION-2026-10-21.md).
  Překrývající se počty testů nesčítám do zavádějícího celkového čísla.
  Diagnostické výstupy pod tests/.tmp a .release jsou lokální podklady,
  nikoli automaticky součást distribuovaného repozitáře.

**Rozhodnutí navržené k přijetí:** nejprve sjednotit řízení záměru a účinků,
potom nad tím dokončit týmovou práci a artefaktové doručení. Přidávání dalších
jednotlivých výjimek bez těchto hranic by pravděpodobně pokračovalo stejným
cyklem oprav.

---

# Historický snapshot — 21. 9. 2026

Následující původní dokument je zachován pro dohledatelnost tehdejšího review.
Aktuální závěry, implementované mechanismy a zbylé mezery jsou popsány výše.


# RTX SPARK AI — architektura pro nezávislou revizi

**Stav k 21. 9. 2026.** Dokument popisuje skutečný pracovní strom aplikace,
odděluje vydaný produkt, nevydané opravy a budoucí návrh. Je určen k posouzení
dalšími agenty i člověkem; není potvrzením, že všechny úkoly již spolehlivě fungují.

## 1. Rozsah a identita snapshotu

| Položka | Stav |
| --- | --- |
| Produkt | Osobní desktop aplikace pro chat, práci se soubory, výzkum a plánované úlohy. |
| Manifest | `spark-chat`, verze `1.0.3`, autor Igor Stanek; About zobrazuje manifest a `@Igor Stanek™`. |
| Popisovaný zdroj | Větev `fix/handoff-continuation`, základ main `319e182`, včetně neucommitovaných oprav a nových modulů. |
| Publikovaná verze | Tag `v1.0.3` odkazuje na `ebebca17db69ed78182f90085eae043e180b4fe5`; neobsahuje všechny zde popsané nevydané opravy. |
| Tato pracovní sada | Žádný nový instalátor, version bump, merge ani release. Uživatel výslovně požaduje nejdříve review architektury. |
| Testovací host | Skutečný Windows x64. Implementace musí zachovat ARM64; nativní ARM64 test této sady zde nebyl proveden. |

Změna zdrojů neaktualizuje nainstalovanou aplikaci. Stejné číslo manifestu
neprokazuje shodný obsah checkoutu a vydaného instalátoru. Oponent musí pracovat
s celým uvedeným pracovním stromem, ne pouze s čistým tagem 1.0.3.

Navazující podklady:

- [Detail desktopu, UI a lokálních modelů](ARCHITECTURE-DESKTOP.md).
- [Detail agentního harnessu a jeho mezí](ARCHITECTURE-HARNESS.md).
- [Detail dat, oprávnění, integrací a paměti](ARCHITECTURE-DATA.md).
- [Samostatný návrh centrálního orchestrátora](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md).
- [Zadání a otázky pro nezávislé review](REVIEW-BRIEF.md).
- [Skutečné runtime výsledky včetně neúspěchu](LIVE-VALIDATION-2026-09-21.md).

## 2. Pojmy, které se nesmějí zaměňovat

| Pojem | Význam v současném kódu |
| --- | --- |
| Bot | Profil: identita, instrukce, specializace, model/endpoint, povolení spolupracovníci a vlastní paměť. Není to oddělený proces ani uživatelský účet OS. |
| Spark | Výchozí bot s koordinačními instrukcemi. Nemá zvláštní serverový dohled nad všemi ostatními běhy. |
| Conversation | Trvalá historie patřící domácímu botovi; může obsahovat zprávy různých mluvčích po handoffu. |
| Run | Jedno serverem řízené spuštění s vlastním časem, rozpočtem kol, workspace a výsledným stavem. Continue je nový run. |
| Handoff | Po schválení uživatelem přepne aktuálního bota a model uvnitř stejného runu/konverzace. Neponechává původního bota paralelně dohlížet. |
| Delegation | Omezené read-only konzultace v samostatných dětských konverzacích a runech; rodič čeká na výsledky. |
| Task / schedule | V dnešní části aplikace Tasks především uložený časový plán. Zatím nejde o univerzální nadřazený graf práce napříč runy. |
| Contract | Strukturovaná interpretace cíle modelem včetně akceptačních kontrol. Není to oprávnění ani automaticky úplný přepis uživatelova zadání. |
| Verification | Výsledky konkrétních kontrol provedených kódem. Platí pro ověřený stav a sílu daných kontrol. |
| Receipt | Uložený souhrn běhu, změn, chyb, zdrojů a kontrol. Není nezávislou zárukou správnosti všech tvrzení. |
| Learning | Zdrojově dohledatelné poznámky a historie pro budoucí prompt. Netrénuje váhy modelu. |

## 3. Procesy a hlavní vrstvy

```mermaid
flowchart TB
  subgraph Host[Počítač uživatele]
    E[Electron main: okno a nativní služby]
    N[Node / Next server na loopback]
    R[React renderer]
    E --> R
    E --> N
    R <-->|HTTP JSON a SSE| N
    N --> H[Harness a dispatch nástrojů]
    H --> D[(SQLite)]
    H --> F[Workspace, profil, paměť, artefakty]
    H --> L[Vlastněný proces llama-server]
    H --> M[MCP stdio a shell procesy]
    N --> E
  end
  H --> P[Modelový provider: LAN nebo cloud]
  H --> G[Google Workspace read API]
  H --> S[Web, X a generování obrázků]
  H --> RM[Vzdálené MCP HTTP/SSE]
```

Desktop vstup je `electron/main.js`. Připraví profilové cesty, nativní funkce,
loopback adresu a Next standalone server; renderer používá lokální HTTP API.
Konkrétní implementace běží v jednom desktop hlavním procesu s načteným serverem,
plus Chromium procesy a případné externí nástrojové/modelové procesy. Diagram
odděluje odpovědnosti, nevyhlašuje každý obdélník samostatnou OS službou.

Frontend je Next App Router a React. Hlavní chatové řízení je v `app/page.tsx`;
nastavení, boty, artefakty a receipts mají samostatné komponenty. Serverové
route handlery volají moduly `lib/`. Native služby jsou dostupné serverové straně;
renderer nemá přímý Node přístup ani tokenový vault.

Technologický základ z manifestu: Node nejméně 22.13, Electron 44, Next 16,
React 19, TypeScript 5.9, vestavěné `node:sqlite`, MCP SDK, Zod, sharp,
PDF.js/canvas a mammoth. Rozhodující přesné dependency verze pro reprodukci
obsahuje lockfile; major/minor zde popisují snapshot, nejsou doporučením k upgradu.

## 4. Průchod jedním uživatelským požadavkem

```mermaid
sequenceDiagram
  participant UI as Chat UI
  participant API as POST /api/chat
  participant Run as beginRun / executeRun
  participant DB as SQLite
  participant Loop as runChat
  participant Model as Provider
  participant Tool as executeTool
  UI->>API: zpráva, conversationId, případně resume
  API->>API: validace, bot/model, zdrojová oprávnění
  API->>Run: začít serverový běh
  Run->>DB: run, snapshot, uživatelská zpráva
  Run-->>UI: SSE run
  loop dokud je práce a rozpočet
    Run->>Loop: aktuální identita a stav
    Loop->>DB: historie, plán, kontrakt, pozorování
    Loop->>Model: sestavený kontext a povolené tools
    Model-->>Loop: stream textu nebo tool calls
    Loop-->>UI: speaker, text, stages, stav
    Loop->>Tool: validace a případný konkrétní souhlas
    Tool->>DB: výsledky, důkazy, artefakty
  end
  Run->>DB: konečný stav, receipt, journal
  Run-->>UI: konečný run a done
```

Zjednodušený diagram neznamená, že při každé textové odpovědi proběhne tool.
Bez tool calls smyčka posuzuje finální odpověď a případné povinné kontroly.

`app/api/chat/route.ts` kontroluje existující konverzaci, velikost zprávy/příloh,
aktivní run a dostupnost modelu. `beginRun` ukládá run a vlastní AbortController;
unikátní index brání dvěma současným runům v jedné konverzaci. Toto omezení
nebrání dvěma různým konverzacím pracovat nad stejnými soubory.

Odpojení SSE pouze odpojí posluchače. Stop je samostatná serverová operace.
Při pádu procesu se nedokončený běh označí jako přerušený; již odeslané akce
mohly mít efekt. Aplikace nepřehrává slepě poslední side effect.

## 5. Kontext, inference a účtování práce

`provider.ts`, `ollamaChat.ts` a `anthropicChat.ts` sjednocují streaming providerů.
Spojení typu Ollama, OpenAI-compatible a Anthropic mají různé wire formáty.
Modelový katalog, endpoint dostupnost, podpora obrázků a skutečná připravenost
na inference jsou odlišné věci.

`modelContext.ts` zjišťuje dostupný limit ze serveru/modelových metadat, pokud
jsou k dispozici; výsledný limit může být nižší než nastavení uživatele.
`outputBudget.ts` rezervuje prostor pro vstup i výstup a neprovádí nekompletní
tool arguments. `context.ts` skládá historii po celých tool call/result jednotkách,
odhaduje tokeny a podle potřeby promítá starší evidence nebo kompaktuje historii.

| Rozpočet | Aktuální výchozí hodnota / hranice |
| --- | --- |
| Run | 20 kol a 900 sekund; nastavení dovoluje 1–100 kol a 10–7200 sekund. |
| Kontext | 32768 tokenů v nastavení, omezeno modelem/serverem a skutečným requestem. |
| Výstup | Doporučené nastavení 16384 tokenů, efektivní hodnota zohledňuje vstup a model. |
| Handoff | Nejvýše 4 schválené změny odpovědného bota v jednom runu. |
| Delegace | Nejvýše 3 workeři v dávce a 6 za run; worker nejvýše 8 kol / 300 s, zároveň podle rodiče a globálních limitů. |
| X research | Sdílené nejvýše 4 passes za run a jeho konzultanty; dvě po sobě evidované neúspěšné passes další X hledání zastaví. |

Čas čekání na souhlas se odečítá jinak než výpočetní čas: timeout je pozastaven.
Continue začíná s novým run rozpočtem. Zatím není společný persistentní finanční
nebo tokenový rozpočet libovolného řetězce pokračování a všech pomocných modelů.

Úplné původní zprávy a evidence zůstávají v SQLite. `obs_recall` vrací archiv
po stránkách; pracovní kontext může obsahovat jen referenci nebo označený výřez.
Nevydaná oprava promítá velké historické argumenty zápisů jako neprůhledný odkaz
a před zápisem odmítá vlastní archivní placeholder téže konverzace. Nejde o
detektor libovolného neplatného kódu. Odhad tokenů není skutečný tokenizer
všech providerů a kompakce není bezztrátová paměť modelu.

## 6. Spolupráce botů a routing

Existují tři různé mechanismy:

1. **Předběžný návrh specialisty v UI** (`botRouting.ts`): lokální heuristika nad
   specializací a zadáním. Po přijetí vzniká nový chat s aktuálním draftem a
   přílohami; nepřenáší se automaticky stará historie. Volba ponechat bota se
   prosadí v tomto runu. Návrh sám nespouští externí model.
2. **`handoff_to_bot`**: konkrétní schválené předání v aktuálním runu. Recipient
   dostane vlastní model/identitu a zaznamenaný pracovní balíček. Konverzace
   zůstává ve své historii; Spark dál neběží paralelně jako supervisor.
3. **`delegate_tasks`**: paralelní read-only konzultace. Workeři mohou číst,
   vyhledávat a hodnotit povolené podklady; nemohou zapisovat, spouštět shell,
   měnit paměť ani dále delegovat. Rodič vrácený výsledek posoudí a případně provede změny.

Nevydaná handoff oprava zaznamená, že transfer byl opravdu schválen a proběhl,
předá cíl, artefakty, důkazy, stav, překážky a další krok. Úzká ochrana umí jednou
opravit odpověď příjemce, která pouze znovu žádá o již schválený transfer.
Opakované selhání přejde do `needs_review`. Nejde o obecné posouzení splnění úkolu.

Domácí bot konverzace, počáteční snapshot runu a aktuální mluvčí po handoffu
jsou rozdílné identity. Nové Continue začíná podle profilu konverzace; neexistuje
trvalý task owner s garantovaným návratem zapisujícího specialisty k nadřízenému.
Právě tuto mezeru řeší [návrh orchestrátora](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md).

## 7. Nástroje, soubory a prokazování výsledku

Centrální katalog a dispatch jsou v `lib/tools.ts`. Schéma se ověřuje při
provedení, ne pouze při vystavení katalogu modelu. Pravidla workerů, Google
granty a coding approvals jsou dodatečné vrstvy. Text souboru, stránky nebo
popis MCP nástroje není souhlas uživatele.

| Skupina | Důležitá hranice |
| --- | --- |
| Čtení/zápis souborů | `workspace.ts` kontroluje cestu uvnitř workspace, řeší symlinky, hashe a atomické zápisy. Textový soubor/zápis má limit 2 MiB. |
| `edit_file` | Přesná jediná shoda, volitelný expected hash; nejednoznačná náhrada selže. Hash není globální zámek projektu. |
| Shell | Běží jako uživatel OS ve zvoleném pracovním adresáři. Není obecně sandboxovaný. Čas/output/Stop jsou omezené, ale cwd není bezpečnostní izolace. |
| MCP | Stdio procesy a vzdálené transporty. Generic MCP call může mutovat; v této opravě vždy invaliduje staré verification. Read-only workeři jej nemají. |
| Web a X | Zdroje a citace se archivují; počty vyhledávání nebo úspěšný HTTP request neprokazují pravdivost tvrzení. |
| Obrázky | Generování ukládá soubor a metadata. `view_image` předává skutečné pixely podporovanému modelu, nikoli jen název souboru. |
| Google | Vestavěné read-only nástroje s účtovými a bot granty. Nevyžadují instalovaný emailový MCP server. |

`set_task_contract` ukládá kritéria; po workspace akci aktuálního runu je nelze
přepsat. Tento freeze dnes není neměnným kontraktem napříč všemi Continue.
`verify_task` může ověřit příkaz, existenci souboru, text v souboru a zaznamenaný
fetch přesného URL. Příkaz musí skutečně skončit úspěšně bez timeoutu/zrušení.

Před dokončením se kontroluje platné verification, pokud kontrakt kontroly má.
Bez smysluplného kontraktu může legitimní i nedostatečná textová odpověď skončit
`completed`. Volitelný Jev je další modelový úsudek, nikoli autorita k akcím
nebo univerzální důkaz kvality. Zelený výsledek proto potřebuje jasné vysvětlení,
co konkrétně bylo ověřeno.

## 8. Perzistence, paměť a zdrojová oprávnění

`lib/db.ts` používá SQLite s WAL, cizími klíči a průběžnými migracemi. Mezi
hlavní tabulky patří `conversations`, `messages`, `attachments`, `runs`,
`observations`, `agent_state`, `settings`, `delegated_runs`, `scheduled_tasks`,
`scheduled_task_runs`, `agent_memories`, `agent_journal` a `judgments`.
FTS index slouží hledání v minulých zprávách.

| Úložiště | Obsah a životnost |
| --- | --- |
| SQLite historie | Zprávy, tool calls/results, přílohy, runy a receipts; zdroj skutečného minulého průběhu. |
| `agent_state` | Pracovní kontrakt, plán a kompakční paměť konverzace. Nový běžný požadavek a Continue se liší resetem. |
| Per-bot memory/journal | Poznámky podle bota/scope a historie úloh včetně zdrojových vazeb. Nejde o sdílené trénování modelů. |
| Profilové soubory | SOUL/USER a materiály paměti; část je sdílená napříč boty. |
| Workspace | Skutečné uživatelské a generované soubory. Soubor může změnit i jiný proces než aplikace. |
| Konfigurace | Část v DB, provider/config hodnoty v profilovém config souboru a prostředí. Ne všechny klíče jsou OS-encrypted. |
| Google vault | Oddělené šifrované credentials přes Electron safeStorage. Renderer nedostává tokeny. |
| Obsidian | Volitelná kopie zpráv/reportů/poznámek podle konkrétní operace a pravidel pro chráněné zdroje. Není hlavní databází běhu. |

Po ukončení runu se aplikace pokusí uložit receipt a journal; tyto best-effort
zápisy mohou selhat nezávisle na výsledku práce. Dokončený běh může podle
nastavení vytvořit zdrojově podložené lessons pro budoucí použití. Jsou to
poznámky/hypotézy k opětovnému ověření. Selhání učení nebo volitelné zálohy nemá
přepsat výsledek úkolu. Retrieval poznámek neprokazuje jejich pravdivost.

Google účet může být Connected, ale bot bez grantu nedostane Gmail/Drive/Calendar.
Oprava UI zachovává neuložené zaškrtnutí při refreshi metadat a jasně odlišuje
zapnutou službu účtu od přístupu konkrétního bota. Samotný grant se neuděluje
automaticky. Nástrojové a konverzační kontroly se musí uplatnit také při handoffu,
recall, schedule a delegaci.

Automatický journal/backup běhů konverzací s evidovanou Google provenance drží
pouze metadata; explicitní export konverzace do Obsidianu může obsahovat i její
viditelné Google odvozené odpovědi a je odlišná uživatelská operace. Úplné detaily a hranice
sdílených souborů jsou v [datové příloze](ARCHITECTURE-DATA.md).

## 9. Bezpečnostní model a jeho meze

Aplikace je lokální nástroj důvěryhodného uživatele, nikoli multitenant server.
Renderer má context isolation a vypnutou Node integraci. API naslouchá na
loopback; to není totéž jako identita/autorizace každého lokálního klienta.
Pomocník `sameOriginJson` chrání řadu mutujících endpointů před nesprávným
browser origin/content-type; není univerzálně použit na všechny route handlery
(například současný chat POST jej nevolá). Review nemá předpokládat kompletní
centrální HTTP authentication middleware, který zde není popsán ani zaveden.

Coding režim Ask pozastavuje vybrané akce na konkrétním souhlasu. Auto provede
povolené akce bez této mezizastávky, s jednou výjimkou od 22. 9. 2026: příkaz,
který `lib/commandSafety.ts` klasifikuje jako ukončení cizích procesů,
rekurzivní mazání mimo workspace, vypnutí počítače, změnu disku či registru nebo
přepis historie Gitu, čeká na jednorázový souhlas i v Auto režimu (viz
[AUTONOMY.md](../AUTONOMY.md)). Handoff má vlastní souhlas i v Auto režimu.
Pending souhlasy žijí v paměti procesu a nejsou obnovitelné trvalé rozhodovací workflow.

Google granty, read-only worker whitelist a kontrola cest jsou pravidla v kódu.
Obecná bezpečnost libovolného shell příkazu nebo obsahová důvěryhodnost internetu
není zajištěna změnou promptu. Bot není OS sandbox. MCP server a příkazové nástroje
mohou mít širší oprávnění než souborové API aplikace.

Použití cloudového modelu znamená přenos poskytnutého kontextu danému providerovi.
Lokální model pro běžný chat nečiní lokálními samostatně nakonfigurované služby
pro X, obrázky, Jev nebo redukci. Architektura dohledu musí posuzovat tyto přenosy
samostatně, zejména u účtových podkladů.

## 10. Lokální modely a kompatibilita

Modelové soubory spravují `modelLibrary.ts`, `offlineModels.ts` a `localModels.ts`.
`nativeRuntime.ts` volí platformu/architekturu a vhodný runtime; `localModelConnection.ts`
udržuje spojení na lokální OpenAI-compatible server.

„Staženo“, „nalezen executable“, „proces spuštěn“, „model připraven“ a „chat funguje“
jsou různé stavy. Úspěšný Load musí projít readiness kontrolou očekávaného modelu.
Proces aplikace vlastní a smí zastavit pouze svůj runtime. Uložený model se při
startup může obnovit; explicitní Stop záměr obnovy maže, běžné zavření jej zachovává.
Pozdní chyby i zrušení startu potřebují chránit generací/identitou operace.

Síťová Ollama je samostatný endpoint. Odinstalování lokální Ollamy neodstraňuje
lokální llama.cpp a jeho chyby. „Context memory unverified“ u katalogu znamená
nedostatečně ověřený odhad paměti pro požadovaný kontext, nikoli automaticky
poškozený download nebo důkaz chybné architektury executable.

U společného TypeScriptu je třeba zachovat platformní větve, skutečnou architekturu
Electronu/Node, sharp/canvas a externích runtimů. Dependency/binary/build adresáře
se nesmějí kopírovat mezi x64 a ARM64 jako náhrada sestavení pro danou architekturu.
Podrobnější životní cyklus a současné UI jsou v [desktop příloze](ARCHITECTURE-DESKTOP.md).

## 11. Plánované úlohy, UI a distribuce

Scheduler se spouští serverovou instrumentation mimo build. Definice zachycuje
model, workspace, prompt, bot a účtový kontext. Nový výskyt vytváří nový běh;
časový plán není automatické pokračování předchozí konverzace. Zmeškané termíny
se nesmějí přehrát jako neomezená smyčka. Selhání deaktivuje úlohu k review.
Počítač musí být zapnutý a aplikace/server běžet; cloudový worker ani OS wake služba zde není.

Frontend obnovuje chat z DB/API a přijímá živé SSE. Reset konverzace musí atomicky
z hlediska zobrazení vyčistit zprávy, plán, stages, context, aktivní run i preview.
Nevydaná oprava používá guard identity/revize navigace, aby pozdní odpověď
z předchozího chatu nevrátila smazaný plán. UI není vlastníkem běhu.

`code_preview` rozlišuje generování a skutečně uložený soubor. U generovaných
obrázků nová cesta publikuje uložený artefakt do stejného panelu a umí obnovit
referenci posledního runu. Samotná existence této větve kódu zatím nenahrazuje
neprovedený nový placený image end-to-end test.

Next standalone build se čistí a doplňuje v `scripts/bundle.mjs`. Release má
další allowlist/audit proti zabalení historie, credentials a vývojových dat.
Nativní dependency a architektura balíčku musí souhlasit s cílem.
**V této pracovní sadě byl ověřen build/bundle, nikoli vytvořen nový instalátor.**

## 12. Změny v této nevydané sadě

| Oblast | Konkrétní změna | Hlavní zdroje |
| --- | --- | --- |
| Schválený handoff | Serverový předávací balíček, jasný recipient, omezená oprava stale acknowledgement. | `runLoopHandoff.ts`, `runLoopCompletion.ts`, `tools.ts`, `handoffContext.ts`, `handoffContinuation.ts` |
| Dlouhé kontexty | Skutečný serializovaný budget, archiv původních argumentů, neprůhledné reference a předzápisový guard. | `context.ts`, `historicalArguments.ts` |
| X konzultanti | Povolený `x_search` v read-only policy při zachování sdíleného rozpočtu. | `workerPolicy.ts` |
| Workspace/MCP | Jednosouborové hledání; invalidace ověření a freeze kontraktu po MCP akci. | `workspace.ts`, `tools.ts` |
| UI životní cyklus | Reset po delete/navigaci, ochrana před pozdními odpověďmi, správný poslední run. | `page.tsx`, conversation API |
| Artefakty | Event uloženého obrázku a obnova v panelu. | `tools.ts`, `page.tsx` |
| Nastavení | About a skutečná verze, oddělené export/import bloky, zachování Google grant draftu. | `AboutSettings.tsx`, `BotTransfer.tsx`, `AccountsSettings.tsx` |
| Google vysvětlení | Built-in account policy; přesná sanitizovaná chyba vypnutého API. | `googleWorkspacePolicy.ts`, `googleWorkspaceErrors.ts`, accounts API a tools |

Copy/paste obrázků, tlačítko Save v malém okně a další starší opravy jsou v této
sérii také skutečně otestované. Není správné je všechny popisovat jako nové
změny této větve; řada patří do předchozího zdrojového základu.

## 13. Co je doložené a co stále nefunguje

Přesné důkazy a meze jsou v [samostatném reportu](LIVE-VALIDATION-2026-09-21.md).

| Kontrola | Výsledek |
| --- | --- |
| Skutečný cloudový Picaso → lokální Qwen/Mia → HTML | Dokončeno za 209 s, 10 modelových kol, 12 tool calls a 6 kontrol. Nezávislý skutečný browser potvrdil animaci a ovládání. |
| Skutečná delegace výzkumu X | Dokončena s reálným requestem a zdrojovým URL; obsah příspěvku tím není nezávisle fact-checked. |
| Skutečný Electron | About, export/import, PNG upload přes skutečný paste handler/API, Save v malém okně a odstranění plánu/preview po smazání skutečného modelového chatu prošly. PNG test použil syntetickou paste událost, nikoli OS schránku nebo fyzické Ctrl+V. |
| Nativní schránka | Pouze read-only Win32 kontrola: osm existujících formátů včetně OLE private data a bitmap, pořadové číslo beze změny 1840 → 1840. Obnovu všech formátů nelze dostupným clipboard API zaručit, proto nebyla schránka přepsána ani nativní paste proveden. OS clipboard → Electron paste zůstává neověřený; důkaz v `tests/.tmp/native-clipboard-inspection-1790024471953/proof.json`. |
| Google | Po zapnutí API prošly Gmail/Drive/Calendar, Save/reopen grantů a skutečný OAuth refresh bez ztráty draftu. Celý agentový Gmail běh přes lokální Qwen prošel. |
| Skutečný MCP proces | Změnil soubor, invalidoval starou kontrolu, nové ověření správně selhalo. Mechanický test bez modelu. |
| Dlouhý Qwen stress + Continue | **Neprošel.** První běh vložil do JSON historický výřez. Po opravě ochrany Continue vyčerpal další kola čtením bez opravy. Browser potvrdil nefunkční stránku. |
| Regresní sada a build | 391/391 testů, TypeScript a izolovaný production build/bundle prošly; nepřepisuje to výsledek neúspěšného živého testu. |
| Nové generování obrázku | Neprovedeno; automatická kontrola požaduje explicitní souhlas s konkrétním potenciálně placeným requestem. |
| Nativní ARM64 | Na tomto x64 hostu neprovedeno. |

Při Google testech se použil oddělený profil a skutečný účet jen pro povolené
čtení. Instalované nastavení nebylo změněno a cloudovému modelu test neposlal
emailová metadata. Dočasný testovací llama-server byl po ověření zastaven.

## 14. Prioritní otevřené architekturní otázky

1. Trvalý vlastník výsledku a návrat zapisujícího specialisty po handoffu.
2. Rozdíl mezi dokončeným runem a prokázaným splněním původního cíle.
3. Verzování kritérií napříč Continue a zneplatnění důkazů po každé změně výstupu.
4. Detekce stagnace, která pozná opakované čtení stejného stavu, ale neblokuje
   legitimní stránkování. Současné přesné porovnání tool arguments nestačí.
5. Koordinace zápisů mezi různými chaty, workery a schedulerem.
6. Oprávnění a přenos chráněných dat při dohledu Sparka, pomocné revizi a paměti.
7. Obnova po pádu, neznámý výsledek externí akce a expirace jednorázových souhlasů.
8. Celkový rozpočet práce/ceny přes runy a viditelnost automatických eskalací.
9. Jednotná lokální HTTP hranice a audit cest, které mohou spouštět akce.
10. Živé testy na obou cílových architekturách a přesné podmínky dalšího vydání.

Další etapa má být vybrána až po oponentuře. Výchozí návrh zachovává možnost psát
Sparkovi i specialistovi a přidává společný koordinátor v kódu. Nezavádí tím
neomezená oprávnění Sparka, automatické placené retry ani tvrzení, že model
dovede bez výjimky správně posoudit vlastní práci.
