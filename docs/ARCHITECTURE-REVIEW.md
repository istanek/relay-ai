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
- [Samostatný návrh centrálního orchestrátora](SPARK-ORCHESTRATOR-PROPOSAL.md).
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
Právě tuto mezeru řeší [návrh orchestrátora](SPARK-ORCHESTRATOR-PROPOSAL.md).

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
[AUTONOMY.md](AUTONOMY.md)). Handoff má vlastní souhlas i v Auto režimu.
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
