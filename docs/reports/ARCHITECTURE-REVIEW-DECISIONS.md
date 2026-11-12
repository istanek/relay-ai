# Vyhodnocení review od Clauda a MoA

**Dodatek 22. 9. 2026:** Následné zadání uživatele schválilo implementaci a
lokální instalační kandidáty. Níže zůstává původní rozhodovací záznam;
skutečně zavedené části, omezení a odložené návrhy popisuje
[implementační zpráva](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md).
Výsledky nových skutečných běhů jsou v [ověření kandidáta](LIVE-VALIDATION-2026-09-22.md).
Tento dodatek nemění stav dřívějších zveřejněných verzí.

Datum: 21. 9. 2026. Stav: **rozhodnutí pro další revizi návrhu**, nikoli hotová
implementace nebo souhlas s vydáním. Produkční zdroje, oprávnění, modely ani
instalátor se v tomto vyhodnocení nemění.

Posouzené vstupy:

| Review | Identifikace přiloženého souboru | Rozsah podkladů |
| --- | --- | --- |
| Claude | `ARCHITECTURE-REVIEW-RESPONSE_claude.md`, SHA-256 `62f17131a97bb9e4559ecf96a441b2e3965588a4f19ff62edb775448c84116c9` | Výslovně měl hlavní architekturu a návrh; neměl technické přílohy, live report ani zdroje jako podklad uvedeného review. |
| MoA | `ARCHITECTURE-ORCHESTRATOR-CHANGE-PROPOSA_moa.md`, SHA-256 `05fb58da0a4451115c4c5653d942a7326e7137e28dc583db80049a6a29bb346b` | Uvádí hlavní architekturu a návrh, několik dílčích oponentur a agregaci. Počet reviewerů není náhradou důkazu ze zdrojů nebo běhu. |

Obě review byla přečtena celá. Níže jsou jejich návrhy porovnány s aktuálním
pracovním stromem `fix/handoff-continuation` nad `319e182`, včetně nevydaných
oprav, a s již uloženým skutečným Qwen testem. Toto posouzení nespouštělo nový
model, exploit, účetní operaci nebo živý test. Tvrzení o budoucím chování nejsou
označena za již ověřená.

Výchozí podklady: [současná architektura](ARCHITECTURE-REVIEW.md),
[návrh orchestrátora](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md),
[živé výsledky](LIVE-VALIDATION-2026-09-21.md).

## 1. Hlavní závěr

Přijímám společnou diagnózu: chybí trvalá identita práce nad jednotlivými runy,
její odpovědný vlastník a vynutitelné podmínky pokračování/dokončení. Samotná
silnější persona Sparka neřeší předání, stagnaci, změny kritérií ani souběh souborů.

Z MoA přebírám důraz na konkrétní transakce, obnovu, ochranu dat a prokázané
ukončení zapisovatele. Z Clauda přebírám důraz na menší první etapu, jednodušší
uživatelský model, praktické kontroly artefaktů a odložení paralelních zapisovatelů.
Žádné review nepřebírám celé. Některé popisované mezery již částečně pokrývá kód;
některá navržená zjednodušení by odstranila potřebnou ochranu nebo slibovala
garanci, kterou mechanismus neposkytuje.

Označení P0 v review chápu zejména jako **podmínku před rozšířením autonomního
zápisu**, ne jako důkaz několika právě zneužívaných kritických zranitelností.
Přesnou závažnost jednotlivých současných chyb určí spouštěč, dopad a ověření.

## 2. Co převezmu do další revize návrhu

| Oblast / původ | Rozhodnutí a praktické chování |
| --- | --- |
| RootTask nad runy — oba | Jeden cíl, odpovědný bot, verze kritérií a společný rozpočet přežijí Continue, retry i předání. Continue je nový pokus stejné práce, ne nová nezávislá práce bez vazby na předchozí selhání. |
| WorkItem a WorkAttempt — zejména MoA §5 | WorkItem popisuje práci/závislosti; konkrétní životní cyklus vlastní pokus. Výsledek neúspěšného pokusu zůstává terminální. Opravný pokus dostane nové ID/run a vazbu na předchůdce. Nezapisovat dva nezávislé rozporné stavy. |
| Neměnné kritérium a důkaz — oba | Verze obsahuje přesná kritéria, hash a původ autorizované změny. Evidence odkazuje na konkrétní kontrolu a verzi artefaktů. Model si nesmí usnadnit zkoušku přepsáním kritérií po neúspěchu. |
| Strukturovaný balíček a výsledek — Claude §4, MoA §7 | Předat cíl, rozsah, povolené artefakty, granty, rozpočet, předchozí chyby a požadovaný výsledek. Vrácené tvrzení ověřit proti skutečným nástrojům/souborům. Neposílat automaticky celou historii jinému modelu. |
| RecoveryPacket pro Continue — Claude §1b | Standardní záznam posledního pokusu, failed checks, dosavadních změn, nejistých akcí a navrženého dalšího kroku. Doplnit do každého relevantního pokračování bez ručního přepisování uživatelem. Je to zlepšení konstrukce, ne prokázaná jediná příčina minulého selhání. |
| Stagnace — oba | Sledovat cíl čtení, rozsah, aktuální hash, nové důkazy a výsledky kontrol. Opakování bez nového poznatku vyvolá omezenou změnu postupu a případně zastavení s konkrétní překážkou. Legitimní stránkování ani recall po kompakci se nesmějí zaměnit za chybu. |
| Jeden write owner — oba | Společná kontrola pro ruční chaty, Continue, scheduler i delegaci. Expirace ani terminální DB status samy neuvolní prostor, pokud starý proces stále může zapisovat. |
| Trvalé operations a recovery — oba | Zapsat záměr před akcí, identitu požadavku a výsledek. Neznámý výsledek po pádu výslovně uchovat; žádné tiché opakování placené/mutující akce bez doložené idempotence nebo zjištění skutečného stavu. |
| Trvalé souhlasy — oba | Uchovat konkrétní žádost a rozhodnutí; spotřebovat transakčně jednou s kontrolou pokusu, bota, cílového modelu/endpointu, akce, oprávnění a relevantního obsahu. Restart neznamená automatické vykonání staré schválené akce. |
| Jednotný lokální HTTP vstup — oba | Centralizovat autentizaci relace a kontrolu Host/Origin/metod, se schématem pro jednotlivé endpointy. Negativní testy musí pokrýt chat, stop, approvals, export i dispatch. Nejde pouze o přidání helperu do jedné route. |
| Provenance a recipient policy — oba | Kontrolovat všechny odvozené payloady, nejen soubory: pracovní balíčky, odpovědi, události, chyby, titulky, lessons, reduktor a zálohy. Shrnutí samo neztrácí omezení zdrojových dat. Změna modelu/provideru nesmí obejít přístupová pravidla. |
| Kumulativní budget — oba | Rezervovat před souběžným dispatch a účtovat rodiči všechny pokusy a pomocné služby. Oddělit naměřenou spotřebu, odhad a neznámou hodnotu. Continue/reset modelu nesmí vynulovat rozpočet původního úkolu. |
| Nezávislé kontroly artefaktů — Claude §2.5, MoA evidence | Přidat kontroly podle druhu a zamýšleného použití výstupu; u HTML skutečně ověřit požadované chování. Syntaxe/existence bez JS chyb nejsou samy důkaz funkčnosti. |
| UI a odpovědnost — oba | U přímého zadání Mie zůstane responder Mia; u zadání Sparkovi Spark, dokud uživatel nezvolí změnu. Oddělit systémový stav „Dohled“ od zprávy modelu Spark. Žádná prázdná kopie chatu ani povinné skryté cloudové shrnutí. |
| Výsledná zpráva — Claude §3.2 | Stav, artefakty, kontroly a překážky umí sestavit aplikace bez další inference. Model doplní vhodné vysvětlení v povoleném datovém/finančním rozsahu; nemůže přepsat systémový výsledek. |
| Learning — oba | Uchovat historii i neúspěchů. Pozitivní lesson z dílčího výsledku čeká na jeho přijetí/ověření; pozdější vyvrácení se promítne do použitelnosti poznámky. Nezaměnit completed worker run za splněný rodičovský cíl. |
| Testy a postupné zavedení — oba | Deterministický replay zaznamenaných selhání, fault injection a testy invariantu doplní samostatné skutečné běhy. Živý test se nesmí nahradit předepsanou úspěšnou odpovědí. |

## 3. Rozhodnutí tam, kde se návrhy liší nebo potřebují omezení

### 3.1 Databáze: jednoduchý hybrid s jasnou autoritou

Nepřijímám soutěž „přesně čtyři“ versus „co nejvíce tabulek“. Oddělené logické
entity neznamenají povinně oddělenou tabulku pro každou položku. Naopak invariant
jednoho pokusu, spotřeby souhlasu, deduplikace dispatch a write ownership nesmí
zůstat jen uvnitř volného JSON, kde jej DB nekontroluje.

Doporučený první návrh má **aktuální stavové tabulky jako autoritu provedení**,
konkrétní constraints/CAS a neměnný auditní event zapsaný v téže transakci.
Eventy slouží auditu a obnově UI; neslibovat z nich automatický replay externích
akcí. Plný event-sourced rebuild všech stavů teď není podmínkou ani funkcí zdarma.
Vyžadoval by úplná a verzovaná event schémata, migrace a ověřitelný reducer.

Mutex může zjednodušit lokální programový tok. Nenahrazuje transakci nebo DB
unikátnost; import, scheduler, zotavení nebo druhý proces mají být pod stejným
invariantem. SQLite umožňuje pouze jednu současnou write transakci a
`BEGIN IMMEDIATE` může skončit busy; transakce musí být krátká a nesmí držet
otevřenou síťovou či modelovou operaci. [SQLite transactions](https://www.sqlite.org/lang_transaction.html)

Sekvenci eventu přidělit atomickou změnou čítače v transakci. Nekontrolovaný
`SELECT MAX()+1` nepoužít; obecné tvrzení MoA, že je takový výraz zakázán za všech
možných transakčních podmínek, není nutným pravidlem návrhu.

### 3.2 Stavový automat a souhlasy

Převzít úplné tabulky přechodů RootTask a WorkAttempt včetně všech stop/error/
timeout/denial cest. Diagram `failed/needs_revision → queued` bude znamenat
založení navazujícího pokusu, ne přepsání starého výsledku. `completing` je
užitečný stav, ale samotné nové slovo neodstraní souběh nad soubory.

Nesjednocovat rozdílné dnešní volby uživatele: odmítnutý handoff ponechává práci
původnímu botovi; odmítnutí coding akce znamená „Reject and stop“. Zamítnutí
nesmí být impulsem požádat o totéž znovu pod názvem repair. Obnovená žádost po
restartu se znovu zkontroluje; neplatný pokus, změněný obsah nebo odvolaný grant
staré rozhodnutí zneplatní. OAuth token refresh sám není změnou oprávnění;
nová `grantRevision` musí být oddělená od obecného `updatedAt` účtu.

### 3.3 Zapisující delegace a předání odpovědnosti

Claude navrhuje automatický zápis povoleného teammate, MoA zachování souhlasu
pro nového zapisujícího vykonavatele. Pro přechod zachovám **dnešní schválenou
politiku**: seznam teammates sám není nové oprávnění zapisovat cizím jménem.
Nové WorkItem API nesmí tuto hranici obejít.

Budoucí nastavení může srozumitelně povolit práci specialistů v rámci již
autorizovaného zadání bez potvrzování každého interního kroku. To je samostatná
produktová politika, ne automatický důsledek nové tabulky. Nemá zpřísnit všechny
stávající akce na Ask ani bez oznámení odstranit dnešní handoff souhlas.

Koordinační schopnost může být vlastností profilu s výchozím Sparkem, nikoli
hardcoded výjimkou podle názvu. Změna respondéra zůstává viditelná. Jednoduchý
pozdrav nepotřebuje viditelný graf úkolů; pracovní identita se vytvoří před
první řízenou akcí nebo při explicitním cíli/kontraktu. Textový výzkumný úkol
ji může potřebovat i bez zápisu souboru.

### 3.4 Write ownership, procesy a snapshoty

Expiry/heartbeat ponechat nanejvýš jako detekci ztraceného vlastníka. Uvolnění
vyžaduje bezpečné ukončení starého vykonavatele nebo dostatečnou izolaci.
**Ani terminální stav pokusu není termination proof.** Ověřovat identitu procesu,
ne pouze recyklovatelné PID. Sdílený llama-server nebo persistentní MCP server
není totéž co shell jednoho pokusu; jejich ukončení nesmí zrušit nesouvisející práci.

Zámek musí pracovat s kanonickým a překrývajícím se scope, nejen shodou textu
cesty. Git worktree odděluje běžné soubory, ale není OS sandbox a neizoluje
libovolný shell, absolutní cesty nebo externí side effects.

Převzít neměnné kopie/manifesty relevantních vstupů a výstupů. Zachytit také nové,
smazané a netrackované soubory; současný index/tree hash nemusí představovat
skutečný pracovní obsah. Ověření vztáhnout k uchovanému snapshotu a kontrolovat
aktuálnost publikovaných výstupů; dvě hash kontroly kolem mutable souboru samy
neznamenají atomickou ochranu před jiným OS procesem.

Obnova souboru nesmí přepsat mezitím provedenou uživatelskou změnu. Externí akce
nemají obecné „undo“. `git stash create` bez uložené reference také není trvalý
backup všech pracovních souborů; nenasazovat automaticky destruktivní stash/pop.
[Git stash](https://git-scm.com/docs/git-stash)

### 3.5 Externí operace a outbox

Převzít capability registry pro třídu vedlejšího účinku, timeout/cancel,
idempotenci a způsob zjištění skutečného výsledku. Outbox/intent a stavový přechod
patří do jedné DB transakce. Síťový send do ní atomicky zahrnout nelze.

Před možným odesláním zaznamenat přechod do stavu, který se po pádu považuje za
nejistý. Mezera send → záznam sent nesmí vypadat jako „určitě neodesláno“.
Dispatcher nesmí cizímu consumeru znovu vydat nejistou ne-idempotentní operaci
jen proto, že zanikl proces. Unikátní klíč v naší DB nezajistí deduplikaci u
služby, která jej nepodporuje. Reconciliation potřebuje konkrétní smlouvu služby;
ne každý read-back bezpečně prokáže, že akce neproběhla.

### 3.6 Autentizace, SSE a HTML verifikátor

Převzít centralizovaný perimeter; **token nedávat do URL**. Dnešní chat je fetch
POST se SSE body a může používat hlavičku. Upload má multipart, obrázky/download
GET a OAuth callback vlastní state/PKCE flow; nelze na všechny endpointy slepě
vynutit stejný JSON formát nebo renderer bootstrap.

Bearer token dostupný napadenému rendereru neřeší sám XSS ani silně privilegovaný
lokální proces. Doplnit přiměřenou kontrolu nativního bridge, navigace, obsahu a
oprávnění. Skrytý HTML verifier nesmí automaticky získat app session, native API
nebo síťový přístup k účtům/localhost službám; potřebuje izolovanou session,
omezení sítě a času a konkrétní funkční kontroly. [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)

SSE replay převzít s durable sekvencí a deduplikací; nový observer se připojí
k existujícímu runu a **znovu neodešle původní chat POST**. Zůstanou identity/
revize navigace, pravidla pro snapshot a zacházení s chybějícím či smazaným eventem.
Replay a klientská obnova nejsou automaticky hotové jen přidáním `id:`.

### 3.7 Kompakce, stagnace a schopnosti modelu

Do aktivního kontextu dávat výsledek zápisu s cestou/hash/velikostí místo
kopírovatelného historického výřezu; současná větev už používá neprůhledné odkazy.
Přesné historické argumenty zachovat v archivu pro audit a zotavení. Soubor na
disku je aktuální obsah; historický argument není důkaz úspěšného zápisu.

Cache čtení musí revalidovat aktuální obsah a při vracení jasně označit provenance
a rozsah. „Už to máš“ neplatí, jestliže kompakce obsah z promptu odstranila.
Pouhá změna plánu nebo opakovaný stejný neúspěšný test nemají neomezeně resetovat
stagnaci. Prahy budou měřené a omezené, ne arbitrární trest za malé modely.

Profil schopností modelu přijímám podle testů konkrétního modelu/runtime/
konfigurace. Dlouhou práci rozdělit na menší ověřitelné kroky; nezakazovat ji
na základě odhadnutého počtu parametrů. Nedostupnost, odmítnutí přístupu, 429 a
trvale nepodporovaná funkce se nesmějí všechny přejmenovat na stejný blocked.
Žádný tichý fallback z lokálního modelu do cloudu.

Constrained decoding použít tam, kde ho konkrétní provider podporuje.
llama.cpp dokumentuje převod části JSON Schema do gramatiky. Jde o omezení
tvaru výstupu, nikoli důkaz správnosti výsledku nebo odstranění hard limitu
generování či přerušeného transportu. Runtime validace a odmítání částečných
tool calls zůstanou. [llama.cpp grammars](https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md),
[server limits](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

Handoff acknowledgement guard nyní **nerušit**. Může se stát zbytečným po přechodu
na nový tok, ale odebrat jej až po skutečném ověření náhrady a migrace. Samostatný
balíček modelu konstrukčně negarantuje rozumnou odpověď.

### 3.8 Datová politika, migrace a cena

Labely přiděluje/dědí server z reálných vstupů. Model nesmí prohlásit vlastní
shrnutí za anonymní a odstranit tím omezení. Kontrola recipienta zahrne model,
endpoint, bot a účel; nepoužívat samotnou endpoint URL jako kompletní identitu.
Explicitní lidský export zůstává odlišný od automatické zálohy/modelového
přenosu. Přísnější pravidla nesmějí být potichu připsána dnešnímu chování.
Auditní metadata a citlivé payloady potřebují definovanou retenci i smazání;
append-only nemá znamenat povinné navždy uchovávat celé emaily.

Migrace má být aditivní/idempotentní a zachovat původní historii. Neodvozovat
zpětně spolehlivý task graph z každého starého runu: nejprve nové úkoly, staré
záznamy jako legacy s původem; pracovní vazbu vytvořit při explicitním Continue.
Existující schedule lze použít jako template/reference bez nutnosti okamžitého
přejmenování nebo přepisu všech tabulek. Živého cizího vlastníka neoznačit za
přerušeného jen proto, že startuje nový proces.

Ledger musí zahrnout běžnou inferenci, konzultanty, Jev, reduktor, titulky,
learning, X i obrázky a jejich retry. Uchovat `reported / estimated / unknown`,
rezervaci a vypořádání. Tokeny nejsou faktura; cena potřebuje známý sazebník,
verzi, měnu a nákladovou jednotku. Při chybějící hodnotě nepředstírat nulu.

## 4. Faktické korekce review podle současného kódu a důkazů

| Tvrzení v review | Ověřená korekce | Podklad |
| --- | --- | --- |
| Přidat single-instance lock, náhodný port a loopback. | Už jsou v desktop startupu. Chybí další autentizace a robustnější process recovery. | [main.js](../../electron/main.js), `requestSingleInstanceLock`, `freePort`, `HOSTNAME`. |
| Node na Windows nezabíjí potomky, proto přidat taskkill. | Shell a MCP už používají `taskkill /T /F`; při nejistém ukončení existuje chyba. Chybí trvalá evidence/ověření po pádu, ne všechny tyto kroky. | [workspace.ts](../../lib/tools/workspace.ts), [mcpServers.ts](../../lib/integrations/mcpServers.ts). |
| In-memory approvals nechrání proti dvojí spotřebě. | Dnes se pending položka synchronně odstraní před pokračováním. Chybí trvalost a transakce napříč restartem, ne procesní jednorázovost. | [toolApprovals.ts](../../lib/tools/toolApprovals.ts), `decideApproval`. |
| Continue nevědělo o chybném JSON, proto začalo číst. | Skutečný pokračovací prompt výslovně popsal neplatné inline demo JSON, zkopírovaný placeholder a požadované kontroly. Přesto model neopravoval. Strukturovaný packet je vhodný návrh, tato kauzální diagnóza není doložená. | Lokální `tests/.tmp/continue-live-compaction.mjs:33` a nezměněný live report. |
| Selhal malý model s ~3B aktivních parametrů. | Test identifikuje `Qwen3.8-27B-UD-Q4_K_M`; důkaz o ~3B aktivních parametrech v testu není. Katalogový 35B-A3B je jiná položka. Z tohoto selhání nelze odvodit schopnostní tier ani jedinou příčinu. | [modelCatalog.ts](../../lib/models/modelCatalog.ts), live `live-smoke-report.json`. |
| Všechna volání jdou přes provider.ts; účtování je vždy exaktní. | Jev, X a image mají vlastní transporty; `completeText` vrací jen text. Usage může chybět nebo se ztratit při přerušení. | [provider.ts](../../lib/models/provider.ts), [typesafe.ts](../../lib/review/typesafe.ts), [xSearch.ts](../../lib/tools/xSearch.ts), [imageGeneration.ts](../../lib/tools/imageGeneration.ts). |
| Kompakční `agent_state` je per-run. | Klíčem je conversation_id; nový run/Continue s ním pracují odlišně. Migrace musí respektovat skutečný scope. | [db.ts](../../lib/storage/db.ts), [chat route](../../app/api/chat/route.ts). |
| JSON schema z principu vyloučí neúplný výsledek. | Gramatika nezruší tokenový limit ani přerušený stream. Platný JSON navíc může obsahovat věcně chybný kód nebo stav. | [provider.ts](../../lib/models/provider.ts), [outputBudget.ts](../../lib/agent/outputBudget.ts), výše uvedené llama.cpp docs. |

## 5. Co odložím nebo nepřevezmu

- Paralelní zapisovatele a automatické merge worktrees odložit. První použitelná
  verze má jednoho zapisujícího specialistu a více read-only konzultantů.
- Krátký shell denylist nepoužít jako důkaz bezpečnosti. Lze jím doplnit UX,
  ale shell má mnoho ekvivalentních způsobů provedení. Potřebujeme známé
  capabilities, souhlasy/omezení a skutečné testy prompt injection.
- Nerušit handoff tool/guard ani zavedené souhlasy pouhým přejmenováním na
  WorkItem. Nejprve funkční náhrada a jasná kompatibilita starých chatů.
- Nenasadit automatické ukončení všech uložených PIDů nebo reset všech running
  záznamů. Vlastnictví a živý proces se musí ověřit.
- Nevydávat schema, stav `completing`, dvě hash kontroly, mutex nebo lease za
  úplnou izolaci. Každý řeší konkrétní část, ne všechny možné závody a side effects.
- Nepřijmout odhad „A0 za několik dnů“ bez konkrétního rozsahu. Devět rozsáhlých
  oblastí má odlišné závislosti a testovací náklady.

## 6. Doporučené pořadí a podmínky dokončení

| Krok | Rozsah | Co musí být skutečně ověřeno |
| --- | --- | --- |
| 1. Specifikace a současné mezery | Inventář HTTP a side-effect cest, transition tables, policy matrix; cílená oprava stagnace/Continue a nezávislé kontroly výstupů. | Původní typ dlouhého Qwen selhání se nesmí schovat změnou zadání; skutečná oprava souboru a funkční browser test. Neoprávněné API volání se nesmí vykonat. |
| 2. Trvalý úkol a bezpečná exekuce | RootTask/attempt, verze kritérií, ledger, operations/outbox, persistent souhlasy, jeden write owner a recovery. | Pád před send, po send, během zápisu a approval; žádné tiché opakování. Dva chaty + schedule nepřepíšou jeden projekt souběžně. |
| 3. Přímý specialista a Spark | Typované balíčky/výsledky, rodič přijímá výsledek, jednotný dohled; Spark volitelně plánuje. | Zadání Sparkovi i Mie, skutečný návrat práce, jeden responder, bez neoprávněného přenosu lokálních/Google dat do cloudu. |
| 4. Vydání až po schváleném review | Praktická UI obnova, fault/replay testy i samostatná živá sada, x64 a ARM64. | Zachované neúspěšné důkazy, test skutečných procesů na obou architekturách; nový instalátor až po následném zadání uživatele. |

První krok není slib, že se úkol automaticky podaří libovolnému modelu. Testy
budou zvlášť reportovat invariant harnessu, výsledek konkrétního modelu a meze
ověření. Zelený deterministický replay doplňuje skutečnou úlohu; nenahrazuje ji.

Tento dokument uzavírá **vyhodnocení review**, nikoli opravu všech výše uvedených
mezer. Doporučené změny dosud nejsou provedené v aplikaci a současná neúspěšná
živá stress úloha zůstává zaznamenaná jako neúspěšná.
