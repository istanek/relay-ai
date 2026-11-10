# Návrh: Spark jako koordinátor všech úkolů

Stav k 2026-09-21: **návrh k oponentuře, není implementovaný**.
Popis existující aplikace je v [architektuře](reports/ARCHITECTURE-REVIEW.md).
Tento dokument neuděluje nová oprávnění, nemění nastavení botů a nepředepisuje
automatické předávání citlivých dat jinému modelu.

## 1. Požadované chování pro uživatele

Uživatel může zadat úkol Sparkovi i konkrétnímu specialistovi.

| Vstup | Kdo komunikuje | Kdo pracuje | Co hlídá aplikace |
| --- | --- | --- | --- |
| „Sparku, vygeneruj obrázek a vytvoř podle něj web.“ | Spark | Picaso vytvoří obrázek, Mia web, případně další bot provede kontrolu. | Závislosti, předání souborů, ověření, rozpočet a jeden výsledný stav. |
| „Mio, oprav tento web.“ | Mia | Mia; povolené konzultace podle potřeby. | Stejný životní cyklus a pravidla; není nutná druhá konverzace se Sparkem. |
| „Elone, najdi podklady a nech je zkontrolovat.“ | Elon nebo Spark podle zvoleného režimu. | Elon vyhledává, recenzent dostane povolené podklady. | Původ zdrojů, výsledek recenze, limity hledání a nedokončené kroky. |

Přímé oslovení specialisty nemá vždy spouštět placené druhé LLM nad celou
konverzací. Výchozí doporučení je **společný deterministický koordinátor běhu**
a Spark jako plánovací/koordinační model jen tam, kde je potřebný a povolený.
V UI lze jednotný dohled nazvat Sparkem; technická dokumentace musí rozlišovat
serverový koordinátor a modelovou personu Spark.

U jednoduchého přímého úkolu zůstane odpověď od Mii. U vícekrokové práce zadané
Sparkovi skládá konečnou odpověď Spark. Změna odpovědného bota musí být viditelná.
„Dohled“ nesmí slibovat automatickou kontrolu správnosti všeho, co bot napíše.

## 2. Co dnes chybí

Současný harness umí serializovaný handoff ve stejném běhu a oddělené read-only
konzultanty. Nemá trvalý graf hlavního úkolu a pracovních položek, společný
koordinátor napříč konverzacemi ani řízený návrat zapisujícího specialisty
k nadřízenému úkolu. Profil pojmenovaný Spark nemá zvláštní serverová oprávnění.

Klíčové rozdíly proti dnešku:

1. Předání mění vykonavatele, ale samo není důkazem splnění pracovního kroku.
2. Výsledek specialisty musí být strukturovaně přijat, ověřen a přiřazen rodiči.
3. Čekání, chyba, vyčerpání rozpočtu a úspěch jsou různé stavy.
4. Více zapisujících botů vyžaduje vlastnictví souborů nebo izolované workspace.
5. Obnova po pádu vyžaduje trvalý záznam záměru a výsledků akcí; současná
   in-memory mapa běhů a čekajících souhlasů k tomu nestačí.

## 3. Navrhované rozdělení odpovědností

```mermaid
flowchart TB
  U[Uživatel: Spark nebo specialista] --> API[Task API]
  API --> K[Koordinátor v serverovém kódu]
  K --> DB[(Úkoly, kroky, události, rozhodnutí)]
  K --> P[Volitelné plánování modelem Spark]
  P --> K
  K --> W[Specialisté: oddělené běhy]
  W --> T[Nástroje a kontrola oprávnění]
  T --> A[Artefakty a důkazy]
  A --> V[Deterministické ověření]
  V --> K
  K --> UI[Průběh a výsledná odpověď]
```

**Koordinátor v kódu** vlastní stav, rozpočty, dispatch, souhlasy, rušení,
závislosti, ověření a obnovu. Model mu může navrhovat plán a kroky, ale nesmí
svým textem udělit oprávnění, přepsat výsledky kontrol ani potvrdit vlastní úspěch.

**Spark jako model** rozkládá zadání, vybírá specialisty ze schváleného seznamu,
vyhodnocuje jejich výstupy a skládá odpověď. Jeho úsudek je podklad pro rozhodnutí,
nikoli náhrada stavového automatu nebo kontrol oprávnění.

**Specialista** dostane omezený pracovní balíček, konkrétní výsledek, přístup
k potřebným artefaktům a vlastní díl rozpočtu. Vrací výsledek se zdroji a stavem.
Nevyhlašuje dokončení celého rodičovského úkolu.

**Ověřovatel** spouští zaznamenané kontroly nad aktuálními výstupy. Volitelný
modelový recenzent doplňuje kvalitativní připomínky. Jeho vlastní přístup k datům
a poskytovateli se kontroluje stejně jako u pracovníka.

## 4. Datový model navržený pro migraci

Existující `conversations`, `runs` a `messages` zachovat. Přidat nadřazené entity;
nezaměňovat dnešní `scheduled_tasks` a UI/API Tasks pro časové plány s novým kořenovým úkolem.
Konkrétní SQL názvy jsou otevřené pro review; níže jsou významy, nikoli hotová migrace.

| Entita | Minimální pole | Účel |
| --- | --- | --- |
| RootTask | id, conversationId, entryBotId, responseBotId, objective, contractVersion, state, revision, timestamps | Jeden uživatelský cíl a odpovědný výstup. |
| ContractVersion | taskId, version, immutableCriteria, contentHash, proposedBy, authorizedChangeRef, created | Neměnný přesný obsah kritérií a původ oprávněné změny. |
| WorkItem | id, taskId, parentId, assignedBotId, state, dependencies, workspaceRef, budgetAllocation, attempt | Jedna delegovaná práce včetně závislostí. |
| WorkAttempt | workItemId, attempt, runId, contractVersion, leaseOwner, leaseExpiry, dispatchKey, started, ended | Propojení na skutečný běh; expirace lease sama neopravňuje nového zapisovatele. |
| TaskEvent | taskId, sequence, eventType, actor, payloadRef, created | Audit a zotavení UI bez závislosti na živém streamu. |
| ArtifactRef | id, taskId, producerRunId, relativePath, sha256, mime, bytes, permissionProvenance | Soubor s dohledatelnou verzí a zdrojem. |
| AcceptanceEvidence | taskId, contractVersion, artifactHashes, checks, checkedAt, verifierVersion | Ověření přesného stavu, ne starší verze souboru. |
| ApprovalDecision | id, taskId, attemptId, actorBotId, endpointDigest, grantRevision, actionDigest, scope, state, decidedAt, expiry | Jednorázové rozhodnutí pro přesný pokus, příjemce dat a akci. |
| OperationRecord | dispatchKey, tool, requestDigest, state, externalReference, resultRef | Rozlišení neodeslané, provedené a nejisté externí akce. |

Všechny změny stavu musí kontrolovat očekávanou `revision`. Přidělení práce
a záznam události mají být jedna databázová transakce. Doručení události do UI
může nastat opakovaně; konzumenti deduplikují podle identity/pořadí.

Zápis událostí není slib „exactly once“ pro libovolnou externí službu. Po pádu
mezi požadavkem a uložením odpovědi může být výsledek neznámý. Opakování musí
záviset na podporované idempotenci služby nebo na ověření skutečného stavu.

Reference na verzi kontraktu musí vést k neměnnému obsahu, nikoli k aktuální
přepisovatelné hodnotě v `agent_state`. Oprávněná změna vytváří další verzi,
uchovává důvod/původ a zneplatňuje dotčené důkazy. Model nesmí změnu autorizovat
vlastním tvrzením. Reuse kontrol mezi verzemi vyžaduje explicitní pravidlo.

Provenance není jen vlastnost souboru. Cíl, zadání podúkolu, shrnutí, event
payload, evidence, chyba a navržená lesson mohou také obsahovat chráněná data.
Každý takový uložený či přenášený payload musí mít pravidla zdroje/příjemce;
odvození a agregace zachovávají příslušná omezení. Samotný název „metadata“
neopravňuje jeho odeslání jinému botovi či poskytovateli.

## 5. Stavy a přechody

Navrhované stavy pracovního kroku:

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: splněné závislosti a přidělený rozpočet
  running --> waiting_approval: konkrétní akce
  waiting_approval --> running: platný souhlas
  running --> verifying: výstup předán
  verifying --> completed: splněné podmínky
  verifying --> needs_revision: nesplněná podmínka
  needs_revision --> queued: povolený opravný pokus
  running --> blocked: konkrétní chybějící podmínka
  running --> budget_exhausted
  running --> failed
  running --> interrupted: ztráta procesu
  interrupted --> queued: bezpečné obnovení
  queued --> cancelled
  running --> cancelled
  waiting_approval --> cancelled
```

Diagram není kompletní SQL validátor. Implementace musí explicitně vyjmenovat
povolené přechody i pro čekající/verifikační stav a zamítat pozdní výsledky
staršího pokusu. Zrušený běh se nesmí změnit na dokončený pozdním callbackem.
Převzetí přerušené zapisující práce navíc vyžaduje potvrzené ukončení starého
vykonavatele a jeho potomků, nebo oddělené prostředí bez přístupu ke společným
výstupům. Pokud to nelze prokázat, workspace zůstane blokovaný pro nového
zapisovatele. Odmítnutí staré odpovědi samo nezabrání starému procesu přepsat soubor.

Kořenový úkol lze dokončit až tehdy, když všechny povinné výstupy existují,
platné kontroly odpovídají jejich aktuálním verzím a nejsou otevřené povinné kroky.
Pro textový výzkum nemusí existovat strojově dokazatelná správnost všech tvrzení;
UI musí odlišit dokončenou práci od síly důkazů a výsledku recenze.

Ověření a přechod do completed musí odkazovat na stejný snapshot/revizi
artefaktů. Koordinátor před přijetím výsledku drží příslušné vlastnictví zápisu
a znovu kontroluje aktuálnost manifestu; alternativou je ověření neměnného
snapshotu, který se uživateli skutečně předává. Změna mezi kontrolou a finálním
stavem nesmí nepozorovaně zdědit starý úspěch.

## 6. Předání a návrat výsledku

Pracovní balíček obsahuje:

- původní cíl, konkrétní podúkol a jeho vztah k rodiči;
- omezení, očekávané výstupy a nezměněná akceptační kritéria;
- povolené artefakty jako cesty, hashe a identifikátory, nikoli vložené binární soubory;
- zdroje a jejich provenance, známé chyby, dosavadní rozhodnutí;
- povolené nástroje, účetní granty a cílového poskytovatele;
- přidělený rozpočet, deadline a pravidla dokončení či vrácení překážky.

Odpověď specialisty má kontrakt typu
`{status, summary, artifactRefs, evidenceRefs, failedChecks, blockers, nextAction}`.
Hodnoty jsou návrhem pracovníka. Server kontroluje skutečné běhy, soubory,
výsledky nástrojů a oprávnění. Volný text „hotovo“ ani „předal jsem to Mie“ nesmí
být jediným podkladem pro uzavření kroku.

Pro přímou konverzaci s Miou je nadřazený úkol vytvořen stejně, ale `responseBotId`
zůstává Mia. Zásah Sparka do plánování či změna odpovědného bota se zapisuje do
událostí a ukazuje uživateli. Dnešní schválení handoffu nelze odstranit jako
vedlejší efekt nové architektury; politika automatického delegování potřebuje
samostatné, srozumitelné nastavení a revizi.

Review musí rozhodnout přesnou hranici mezi přidělením práce pod stejným
odpovědným botem a změnou odpovědnosti vyžadující handoff. Do té doby návrh
nepředpokládá automatické odstranění dnešního souhlasu ani obcházení jeho
významu pouhým přejmenováním nástroje.

## 7. Oprávnění a soukromí při dohledu

Spark nesmí získat všechna data jen proto, že je koordinátorem.

Navržený účinný přístup je průnik zadání/rodičovského oprávnění, grantů
specialisty, omezení původního účtu nebo zdroje, nástrojové politiky a omezení
spuštění ze schedule. Oprávnění se kontrolují při dispatchi i při použití
nástroje a návratu dat, ne pouze při vytvoření plánu.

Souhlas se váže také na konkrétní pokus, jednajícího bota, cílový endpoint
a revizi grantů. Změna těchto podmínek během čekání vyžaduje nové posouzení;
staré rozhodnutí se nesmí spotřebovat pro jinou akci nebo příjemce dat.

Pokud Mia zpracovává Gmail pod lokálním modelem a Spark používá cloudový model,
její úplná historie se automaticky Sparkovi neposílá. Koordinátor v kódu může
zpracovat stav úkolu bez modelového čtení obsahu. Ani název, shrnutí či seznam
souborů nelze automaticky považovat za veřejná metadata. Pro modelovou eskalaci
je nutný dovolený příjemce a vhodně omezený pracovní balíček; jinak zůstává
oprava u původního oprávněného bota nebo se požádá o konkrétní rozhodnutí.

Změna poskytovatele, delegování, ukládání do paměti a záloha jsou samostatné
přenosy dat. Audit musí pokrýt všechny, včetně Jev, reduktoru a názvů konverzací.
Nový systém nemá rozšiřovat dnešní read-only Google nástroje o odesílání pošty.

## 8. Paralelní zápisy a pracovní prostředí

První implementační etapa má zachovat read-only paralelní konzultanty a povolit
nejvýše jednoho zapisujícího vykonavatele pro sdílený workspace. Koordinátor
musí pokrýt také ručně spuštěné konverzace a scheduler, jinak je zámek neúplný.

Pozdější paralelní zápisy lze řešit oddělenými Git worktrees nebo jinými
izolovanými adresáři. Samostatně se řeší integrace změn, konflikty a nové ověření
sloučeného výsledku. Optimistický hash jednoho souboru nechrání konzistenci
vícesouborové změny ani libovolné vedlejší účinky shellu.

Pro projekty bez Gitu potřebuje návrh jinou strategii snapshotu/manifestu.
Pro sdílené externí služby potřebuje vlastní limity, idempotenci a rozhodnutí
o souběhu; izolovaná složka to neřeší.

Lease/fencing token lze technicky prosadit pouze tam, kde jej kontroluje
vykonavatel nebo úložiště. Libovolný shell či cizí MCP proces jej automaticky
nerespektuje. První etapa proto potřebuje ověřenou správu životnosti procesů
nebo skutečnou izolaci, ne jen záznam `leaseExpiry` v databázi.

## 9. Zaseknutí a opravné pokusy

Aktuální skutečný Qwen stress test ukázal opakované čtení bez změny výsledku.
Je to konkrétní případ, který má nový koordinátor detekovat, nikoli důvod
neomezeně zvyšovat počet kol.

Doporučené vstupy do detekce: otisk nástroje/argumentů, rozsah čtení, verze
souboru, nově získané důkazy, výsledky kontrol a čas od posledního postupu.
Opakované čtení stejného rozsahu při nezměněném hashi je jiné než legitimní
stránkování velkého souboru. Samotná délka myšlení není důkaz chyby.

Postup eskalace má být omezený a auditovatelný: upozornění s konkrétním důkazem,
jedna změna plánu nebo pracovního balíčku, povolený opravný pokus a poté
`blocked`/`budget_exhausted` s vysvětlením. Změna modelu je viditelná a podléhá
rozpočtu i datovým oprávněním. Retry nesmí resetovat celkový rozpočet rodiče.

Vlastní historické placeholdery musí zůstat technicky nezapisovatelné do souborů.
Výstupní JSON nástroje musí být kompletní. Oprava nikdy nesmí nahrazovat původní
kontrakt slabšími podmínkami jen pro dosažení zeleného výsledku.

## 10. UI a pozorovatelnost

Uživatel vidí jedno místo s cílem, vykonavatelem, stavem, nejbližším krokem,
čekajícím rozhodnutím a důvodem zastavení. Pracovní položky a důkazy lze rozbalit.
Přímá konverzace se specialistou se nesmí zdvojit prázdnou kopií u Sparka.

Pulzující indikátor znamená aktivní práci. Čekání na souhlas a překážka mají
vlastní význam; zelená značí dokončení povinné práce podle zaznamenaných podmínek.
Barva sama nesmí být jediným nositelem stavu. Respektovat omezení animací systému.

Journal zaznamenává i neúspěchy specialistů. Pozitivní automatická lesson
o výsledku čeká na přijetí rodičem a platné ověření příslušné verze; pozdější
odmítnutí nebo zneplatnění důkazu musí lesson označit jako vyvrácenou či
nepoužitelnou. Historii důvodu ponechat. Návrh nesmí zaměnit dnešní trigger
„run completed“ za prokázaný úspěch nadřazeného úkolu.

Po návratu do chatu se stav rekonstruuje z databáze a pořadí událostí. Stream je
zrychlení aktualizací, nikoli jediné úložiště. Odpojení UI nezastavuje práci;
Stop ruší celý vybraný strom a odděluje již provedené akce od zrušených.
Smazání běžícího úkolu potřebuje jasně definovanou politiku zrušení/archivace.

## 11. Etapy bez současného slibu implementace

| Etapa | Výsledek pro uživatele | Podmínka dokončení |
| --- | --- | --- |
| A: trvalý stav | Je jasné, kdo úkol vlastní a proč stojí. | Migrace, verzování, obnova a přesné stavy otestované v běžící aplikaci. |
| B: přímý specialista pod dohledem | Lze psát Mie; úkol nezmizí při předání ani změně chatu. | Jeden zapisující vykonavatel, skutečný návrat výsledku, platné granty. |
| C: Spark skládá vícekrokovou práci | Spark koordinuje závislé specialisty a vrátí jeden výsledek. | Živý end-to-end test včetně selhání a opravy, nikoli pouze předepsaný mock. |
| D: bezpečný souběh | Více specialistů může vytvářet oddělené změny. | Izolace, integrace, konflikty a ověření výsledné verze. |
| E: provozní odolnost | Úkoly přežijí restart předvídatelně. | Pád během zápisu, externí akce i souhlasu bez tichého opakování. |

Etapa A již musí bezpečně rozpoznat přerušení, zachovat nejistý výsledek akce
a zabránit automatickému opakování nebo souběhu se starým procesem. Etapa E
přidává širší automatickou obnovu a provozní ergonomii; základní bezpečnost při
pádu nelze odložit až po povolení zapisujících specialistů.

Nejdříve má proběhnout review architektury a priorit. Odhady termínů, změny
placených poskytovatelů, nové bezpečnostní politiky a instalátor nejsou tímto
dokumentem schválené ani hotové.

## 12. Povinné scénáře budoucí revize a živého ověření

1. Spark → Picaso → Mia → kontrola → výsledná odpověď; skutečný obrázek i web,
   kontrola souborů a nezávislé otevření v browseru.
2. Stejné zadání přímo Mie, viditelný dohled, bez dvojí odpovědi a duplicitní práce.
3. Vyčerpaný kontext, opakovaná čtení, neplatné argumenty, chybějící artefakt,
   nesplněná kontrola, nedostupný model a vyčerpaný rozpočet.
4. Stop/pád/restart v průběhu delegace, zápisu, čekání na souhlas a návratu výsledku.
5. Dva chaty a schedule zapisující do stejného projektu; žádné tiché přepsání změn.
6. Google grant odvolaný během práce; lokální specialista a cloudový koordinátor;
   žádný nepovolený přenos při review, paměti, titulku nebo záloze.
7. Pozdní nebo duplicitní výsledek starého pokusu nesmí dokončit novější úkol.
8. Instalovaná aplikace na skutečném Windows x64 i ARM64; ověřit také externí
   procesy, native moduly a restart modelu. Architekturní unit test ARM nenahrazuje.

Pro každý scénář oddělit vlastnost kódu, chování konkrétního živého modelu a
omezení ověření. Zachovat neúspěšné důkazy. Oponent může navrhnout lepší architekturu;
nemá upravovat zadání nebo testovací podmínky tak, aby existující běh pouze prošel.
