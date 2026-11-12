# Audit harnessu, 11. 11. 2026

> English translation: [HARNESS-AUDIT-EN-2026-11-11.md](HARNESS-AUDIT-EN-2026-11-11.md).
> The Czech text below is the original and the record.

Čtyři souběžné audity (jen čtení) nad větví `night/audit-20261111`: kontrakt a verifikace (A), smyčka kol a ukončení
běhu (B), delegace a brány nástrojů (C), efektivita podle čtyř živých ABYSS běhů z 10. 11. (D). „Spuštěno“ znamená,
že auditor nález předvedl skriptem proti skutečným modulům; „čtením“ znamená, že plyne z kódu.

Stav: **opraveno** (commit), **otevřené**, **rozhodnutí** (mění chování nebo je věcí názoru vlastníka).
Stav se doplňuje průběžně; platí poslední verze tohoto souboru.

## D. Efektivita (měřeno)

| Běh | Koordinátor / worker | Stav | Čas | Kola | Prompt tokeny (cache) | Komprimace |
|---|---|---|---|---|---|---|
| 1 (14:39) | GLM / Qwen 32k | needs_review | 2 328 s | 219 | 4,21 M (73 %) | 35 |
| 2 (16:26) | Qwen 65k / Qwen 65k | completed | 687 s | 62 | 1,39 M (88 %) | 0 |
| 3 (19:08) | GLM / Qwen 65k | completed | 1 695 s | 221 | 5,33 M (89 %) | 0 |
| 4 (21:21) | GLM / Qwen 65k | completed | 1 857 s | 230 | 6,01 M (93 %) | 0 |

Kam mizí čas a tokeny:
- 425 ze 732 kol (58 %) je jediná akce v prohlížeči. U coding workera 62 % kol, u reviewera 81 %.
- 11 ze 13 ověření u workera selhalo; 47 z 56 neprošlých kontrol byly kroky kontroly (nejednoznačný selektor 17,
  skrytý/vypnutý cíl 13, selektor nic nenašel 8, `wait_for` vypršel 8), ne aplikace. Selhání ukončí dávku workera.
- V běhu 4 šlo 12 z 27 kol koordinátora na čtení a odmítnutí hlídače revize (řádky se dozví až z odmítnutí).
- Lokální worker: 52 % výstupních tokenů je uvažování; čtyři zápisy celé stránky trvaly 113–193 s.
- Závěrečná kola (bez katalogu nástrojů) jsou vždy plný miss cache: 14 kol, 322 k tokenů.

| # | Návrh | Odhad přínosu | Povaha | Stav |
|---|---|---|---|---|
| D1 | `browser` přijme seznam kroků ve stejném slovníku jako kontroly (selektory i ref) | −300 kol, 10–15 % času, 35–45 % prompt tokenů | zjednodušení | **opraveno** `a2b61c0` (struktura), `0a1915b` (`untrustedContent`), `bcc953c`: volání je seznam akcí, `steps` až 12, `selector` u click/type/scroll; přínos na živém běhu ještě neměřen |
| D2 | Neúspěšné `verify_task` neukončí dávku workera (konec: úspěch, odpověď, 64 kol) | 5–10 % času | odebrání pravidla | rozhodnutí |
| D3 | Komprimace: krok po kroku, který nedosáhl cíle, má čekat na plný rozpočet; rozpočet se ale posouval o jednotky tokenů a čekání nikdy neplatilo | ~200 s v běhu 1; rozhoduje o použitelnosti 32k | chyba | **opraveno** `25b9c08` |
| D4 | Výsledek `dispatch_coding_worker` rovnou obsahuje změněné úseky (počítají se jako přečtené) | ~10 kol na běh | zjednodušení | částečně `51d6676` (struktura), `8974ba8`: předávka jmenuje přesně to, co brána bude chtít (`sourceToRead` jako argumenty `read_file`), takže odmítnutí `verify_task` odpadá; brána se nemění. „Počítat jako přečtené“ zůstává rozhodnutí: sedm testů výslovně hlídá, že vlastník čte zdroj sám |
| D5 | Kroky kontroly se jednou spustí už při uložení kontroly, když stránka existuje | ~1 opravný cyklus na běh | přidaná validace | rozhodnutí |
| D11 | Síla kontrol (z běhu 11. 11.: 3 ze 16 kontrol by prošly i na rozbité stránce) | správnost, ne čas | měření | **opraveno** `66d2f51`: kontrola s kroky, která platí už na čerstvé stránce, projde a ve výsledku to o sobě řekne (jen poznámka, nikdy selhání). Měřeno ověřovačem, ne posuzováno modelem; kontroly bez kroků (např. `file_contains` pro viditelný text) to nezachytí |
| D6 | Nižší rozpočet uvažování u kol workera (1024 → 512) | do 7 % času | nastavení | rozhodnutí, nejdřív změřit |
| D7 | Zeštíhlit předávku a ozvěnu kontraktu (`workerError` opakuje neúspěchy; `revise_checks` vrací celý kontrakt) | 8–10 k tokenů koordinátora na běh | zjednodušení | otevřené |
| D8 | Závěrečný požadavek se stejným prefixem (katalog + `tool_choice: none`) | 6–8 s na dávku | zjednodušení | rozhodnutí, neověřeno na llama.cpp |
| D9 | Znovu použít účtenku ověření se stejným `evidenceVersion` | 24–39 s na předávku | přidané pravidlo | rozhodnutí |
| D10 | Validátor přijme JSON řetězec tam, kde schéma chce pole/objekt | jedno kolo (32 s v běhu 4) | obecné | **opraveno** |

Další nápady auditorů: delší okno pro „usazení“ kladných asercí (místo pevných čekání), 2–3 scénáře prohlížeče
souběžně, po `revise_checks` znovu spustit jen nové kontroly, menší účtenky s `checkId`, sonda `/health` modelu
workera během čekání, specialisté souběžně (zámek jen kolem uložení obrázku), detekce slepé uličky přes dávky
(stejná množina neprošlých kontrol třikrát).

## B. Smyčka kol a ukončení běhu

| # | Nález | Ověření | Stav |
|---|---|---|---|
| B1 | Časový limit běhu zůstává aktivní po návratu smyčky (`lib/execution.ts:115-151`, `lib/runs.ts:42`): generování názvu nebo úklid po dokončení shodí hotový běh na `budget_exhausted`, nebo plot čerstvosti vrátí „soubory se změnily“ kvůli přerušení | čtením | **opraveno** |
| B2 | Odpověď uvnitř časové rezervy: vlastní závěrečné `verify_task` harnessu se odmítne (`runLoopDispatch.ts:83`), usazení procesů má 1 ms (`runLoopCompletion.ts:177`) | čtením | otevřené: projeví se jen při nastaveném limitu času nebo požadavků |
| B3 | Chyby nástrojů se počítají jako nový důkaz (`runProgress.ts:401`): odmítnutí `verify_task` s měnícím se textem a opakovaně selhávající příkaz s měnícím se časem nejsou stagnace | spuštěno | **opraveno** |
| B4 | Po vyčerpané obnově streamu další prázdná/přerušená odpověď shodí běh na `failed`; závěrečné kolo nemá obnovu žádnou (`llm.ts:569-610`) | čtením | **opraveno** `f054a0d`: jedna obnova na epizodu pokroku zůstává; po ní už běh neselže, ale dostane jedno závěrečné kolo bez nástrojů, posouzené podle zaznamenaných důkazů (hotová ověřená práce skončí `completed`, jinak `needs_review` s důvodem). Odpoledne tu stálo, že takový běh v logu není; večer 11. 11. jeden takto skončil `failed` (viz dodatek níže) |
| B5 | `workerStillRunning` z nesprávné fáze: „No coding worker has run“ dostane akci „Wait for the coding worker“ (`runLoopCompletion.ts:197`) | spuštěno | **opraveno** |
| B6 | Konzultant/specialista nemůže na sdíleném limitu požadavků poslat závěrečnou odpověď (`taskCoordinator.ts:121`) | spuštěno | otevřené: projeví se jen při nastaveném limitu času nebo požadavků |
| B7 | Kolo, které je jen textové volání nástroje, se přijme jako odpověď; `withoutTextToolCalls` vrací syrový text, když nic jiného nezbude | čtením + spuštěno | **opraveno** |
| B8 | Počítadlo stejného bloku platí celý běh a klíčuje se volným textem; chybějící výstup znovu spouští celé ověření | čtením | ponecháno: počítat jen opakování bez nového důkazu by uvolnilo pojistku proti nekonečnému opakování (úprava souboru → stejné selhání); test drží dnešní chování. V logu zasáhla `completion-blocked` dvakrát a žádný běh kvůli ní neskončil chybně |
| B9 | Přerušené výsledky („Send now“) se počítají jako stagnace | spuštěno | **opraveno** |
| B10 | Závěrečné kolo zahájené pozdě je přerušitelné a cesta přerušení nekontroluje `final` | čtením | otevřené: projeví se jen při nastaveném limitu času nebo požadavků |
| B11 | Dvě rozhodnutí „pokračuj“ ignorují sdílený limit požadavků (`llm.ts:730`, `runLoopCompletion.ts:378`) | čtením | otevřené: projeví se jen při nastaveném limitu času nebo požadavků |
| B12 | Po pokračování oříznuté odpovědi posuzuje Jev jen její konec | čtením | otevřené |
| B13 | Výjimka mezi úklidem a `finishRun` nechá běh „running“ (`execution.ts:132-160`) | věrohodné | **opraveno**: reprodukováno testem (nečitelný stav konverzace při dokončování) |

Ověřeno jako správné: meze kol, rozpočet požadavků vlastníka a coding workera, 64kolový checkpoint, stavy řádků
zpráv, jeden výsledek na volání nástroje, Stop, pořadí steeringu, `handleBlocked` (dvě poznámky), žádné „completed“
bez platného ověření, stagnace, Jev.

## C. Delegace a brány nástrojů

| # | Nález | Ověření | Stav |
|---|---|---|---|
| C1 | Hlídač revize chce `read_file` i u souborů, které přečíst nejdou (binární, nad 2 MiB, ne-UTF-8: hash textu ≠ hash bajtů); `verify_task` zůstane odmítnuté (`codingOrchestration.ts:275-325`) | spuštěno | **opraveno** |
| C2 | Žádosti o schválení od specialistů a konzultantů se v chatu rodiče neukážou a čas rodiče běží (`toolApprovals.ts:94`, `runs.ts:79`) | spuštěno | **opraveno**: mění jen, kde je žádost vidět, a pauzu hodin rodiče; co je povoleno, se nemění (citlivý modul, ke kontrole vlastníkem) |
| C3 | Nový soubor specialisty nezneplatní dřívější ověření rodiče | spuštěno | **opraveno** |
| C4 | Složka jde přidělit jako výstup specialisty a stane se neověřitelným výstupem | spuštěno | **opraveno** |
| C5 | Po šesti nedostupných dávkách už úkol nejde nikdy spustit; čekání ignoruje uplynulý čas (`codingOrchestration.ts:35-57`) | čtením | **opraveno** |
| C6 | Dávky bez práce (model neodpověděl, „Send now“) ukrajují z limitu oprav; čekání běží před odmítnutím | čtením | **opraveno**: dávka, ve které model neodpověděl, se nepočítá jako pokus; limit se kontroluje před čekáním. „Send now“ se dál počítá |
| C7 | `generate_image` kontroluje cestu až po placeném generování, hlásí nepravdivý důvod a běh pak nejde dokončit | spuštěno | **opraveno** |
| C8 | Existující soubor se počítá jako vytvořený a specialista jako hotový bez zápisu | spuštěno | **opraveno** |
| C9 | Zastaralý hash u HTML výstupu specialisty zapíše sourozenecký soubor mimo přidělení (`tools.ts:766`) | spuštěno | **opraveno** |
| C10 | „Kód není výstup specialisty“ kryje jen 22 přípon (`.ps1`, `.sh`, `.php`, `.json`, `.svg` projdou) | spuštěno | rozhodnutí |
| C11 | Totéž co B5 | čtením | **opraveno** |
| C12 | `generate_image` specialisty přepíše cizí soubor bez schválení a záznamu, hlásí `replaced: false` | spuštěno | **opraveno** |
| C13 | Tři relace prohlížeče pro tři konzultanty a vedoucího: čtvrtý `open` vyhodí čekajícího (`browser-sessions.js:39`) | čtením | rozhodnutí |
| C14 | `workerModelUnavailable` nepozná timeouty spojení a chytí hlášku prohlížeče | spuštěno | **opraveno** |
| C15 | Nepravdivé texty odmítnutí pro roli/příčinu (`tools.ts:430`, `delegation.ts:137,153`) | čtením | částečně `4883ea7`: odmítnutý nástroj dostane větu své role (coding worker už nečte „may only read and search“); texty v `delegation.ts` neprověřeny |

Ověřeno jako správné: pořadí bran v `executeTool`, uzavření specialisty do jeho cest (`..`, velikost písmen,
symlinky), konzultant bez zápisu, zámek zápisu, souběh, rozpočet dětí, fronta lokálního modelu, rozsah revize.

## A. Kontrakt a verifikace

| # | Nález | Ověření | Stav |
|---|---|---|---|
| A1 | Soubor, který úkol zapsal a pak smazal/přejmenoval, zůstává povinným výstupem; ověření nemůže projít (`artifactVerification.ts:63-89`) | spuštěno | **opraveno** |
| A2 | Textové aserce bez selektoru čtou `textContent` těla: zdroják skriptů a skrytý text (falešný průchod, falešné selhání), ořez na 16 000 znaků, tělo s nulovou výškou „není vidět“ (`html-verifier-probe.js:151`) | čtením + DOM v Edge | **opraveno** |
| A3 | Propojená projektová kontrola, kterou plán ověření vynechá, blokuje požadavek navždy („no result yet“) | spuštěno | **opraveno** |
| A4 | `readContract` vyhodí výjimku na starém kontraktu (Playwright selektor v kroku, review bez `paths`): stav konverzace nejde načíst (`contract.ts:319`) | spuštěno | **opraveno** |
| A5 | MAX_CHECKS 200 počítá i nahrazené kontroly: na stropu nejde přidat ani nahradit | spuštěno | **opraveno** |
| A6 | `checkProblems` přijme cíle, které ověřovač neumí: mimo workspace (shodí celé `verify_task`), URL končící `.html`, čekání nad rozpočet 90 s | spuštěno | **opraveno** |
| A7 | `source_read` se počítá jako důkaz chování i artefaktu (`checks.ts:116`) | spuštěno | rozhodnutí |
| A8 | `projectCheckRunsBehavior` hledá „test“ i v názvu složky (`contract.ts:239`) | spuštěno | **opraveno** |
| A9 | Nahrazení `file_unchanged` jiným zápisem cesty znovu zachytí baseline (obejde „testy se nesmí změnit“) | spuštěno | **opraveno** |
| A10 | Totéž co C3 | čtením | **opraveno** |
| A11 | Aktuálnost review: přepis příkazem po review ji nezneplatní; pozdější běh téhož bota jako specialisty platné review zahodí (`finalReviewEvidence.ts:99-128`) | čtením | otevřené |
| A12 | Odpovědi nástroje kontraktu: „Nothing changed“ při samých odmítnutích; neznámý reviewer nebo `file_unchanged` mimo workspace zahodí celé volání; popis pro koordinátora mluví o příkazech, které nemá | spuštěno / čtením | **opraveno** `ad97f35`: samá odmítnutí už nehlásí „Nothing changed“, neznámý recenzent je jedno odmítnuté review místo ztráty celého kontraktu, koordinátor bez příkazových kontrol o nich v popisu nečte |
| A13 | Prázdný `expected` u `text_contains` projde vždy; prázdný selektor `""` se odmítne, i když „vynech pro celou stránku“ | spuštěno | **opraveno** |
| A14 | Zpětná vazba bez `checkId` (jen index) v omezeném výpisu; chybí důvod u timeoutu; jedna chybná aserce hlášena dvakrát | čtením | **opraveno** `0f52191`, `40e27fd`: neúspěšná kontrola nese id kontraktu, nezodpovězená kontrola říká důvod (timeout a jeho fáze), detail aserce jde modelu jednou |
| A15 | `fill` odmítá `<input type="number">` | čtením | **opraveno** |

Zdvojená pravidla (riziko rozjetí): množina kontrol mířících na soubor (4 místa), prefix `"needs "` jako protokol
(3 místa), účel projektové kontroly (3 místa), text „co dokazuje chování“, text „co dělat po neúspěšném ověření“
(3 různé), limity zapsané ve schématu i v konstantách.

Ověřeno jako správné: účetní kniha kontrol (id, nahrazování, zmrazení), čtení jen aktivních kontrol,
`contractStatus` selhává bezpečně, `completion.ts`, zneplatňování ověření, dávkování asercí, hranice validace
prohlížečových kontrol, limity.

## Dodatek: večerní běhy 11. 11. (build `8KwqHCmiccpSKlAgbvuS3`)

Tři záznamy běhů téhož úkolu (ABYSS) po opravách čtvrtého kola.

| | dopoledne | večer |
|---|---|---|
| Celý běh | 26 min | 21 min |
| Kola workera | 102 | 64 |
| Volání prohlížeče u workera | 75 (každé jedna akce) | 35 (73 akcí) |
| Prompt tokeny koordinátora | 1,17 M | 0,72 M |
| Odmítnutí `verify_task` bránou revize | 3 | 2 |
| Kontroly / požadavky | 16 / 11 | 26 / 13 |

- **D1 se používá**, ale ne hned: první dávka workera poslala 20 jednotlivých akcí a jednu sekvenci, druhá a třetí
  12 sekvencí se 47 kroky (druhá se selektory). Jednou model poslal `"action":"steps"` a v dalším kole to opravil.
- **D11 měří správně a nestačí.** Poznámka „already true before the steps ran“ se objevila u kontroly, která jediná
  kryla požadavek na animovaný sestup (`text_contains body "m"`), a u dvou kontrol prezentačního režimu. Koordinátor na
  ni nereagoval. Ponorka přitom na obrazovce stoupala: stála na místě a částice kolem ní padaly dolů. Směr pohybu žádný
  typ kontroly nepozoruje a recenzent si ho nevšiml. U prezentačního režimu je poznámka přísnější, než by měla (kontrola
  tlačítko rozliší, jen platí i na úvodní obrazovce), takže tvrdá brána z ní být nemůže.
- **D4:** po první a třetí dávce koordinátor přečetl přesně to, co předávka jmenovala, a ověření prošlo napoprvé. Po
  druhé nejdřív upravoval kontroly, čtení přeskočil a brána ho dvakrát odmítla.

Co běhy ukázaly a je opraveno:

| Nález | Oprava |
|---|---|
| Jedna neúspěšná editace workera („No file changed“) rozšířila povinné čtení ze tří změněných míst na celý soubor (739 řádků) | `c4a1254`: neúspěšná operace se v řetězu změn přeskočí; návaznost hashů dokončených změn sama dokazuje, že se nic jiného nezměnilo |
| Koordinátor přidal opravené kontroly a pak stejným textem nahradil původní: šest scénářů běželo při každém ověření dvakrát | `1ce63f5`: náhradou se stane kontrola, která už existuje |
| Následný běh („ukaž důkaz“) pořídil dva snímky, model pak dvakrát po sobě vrátil prázdnou odpověď (šest tokenů, prompt celý z cache) a běh skončil `failed` | `f054a0d` (B4): závěrečné kolo místo selhání |

Co opraveno není: Jev poslal hotovou opravu animace k revizi (výhrada „tvrzení bez důkazu“, 0,86). Zvažovaná změna –
nepovažovat výhradu za nález, když Jev nedostal snímky obrazovky – se **neprovedla**: `tests/review-tool-images.test.mjs`
hlídá opačný případ (neúspěšná akce a tvrzení o úspěchu musí zůstat nálezem i s obrázky) a odpověď agenta tehdy
opravdu tvrdila víc, než měla podložené („zero console errors“, „all other behavior untouched“).

## Dodatek: aplikace zmizela uprostřed běhu (11. 11. dopoledne)

Proces aplikace skončil mezi dvěma kroky koordinátora. V logu nebyla chyba ani `app.quit`, které se při každém
běžném zavření okna zapisuje; hlídací proces Spectre nezapsal `parent_disconnected`. Oba procesy tedy skončily
najednou a bez záznamu: ukončení celého stromu procesů zvenku, nebo pád, který nic nezapíše. Příčinu z toho určit
nejde.

Proto teď každý konec zanechá stopu (`electron/session-record.js`, `electron/main.js`):

- `app.exit` s návratovým kódem při každém ukončení, které provádí sám engine,
- `app.previous_session_not_ended` při dalším startu, když předchozí relace svůj konec nezapsala,
- `app.child_process_gone`, `app.render_process_gone`, `app.uncaught_error` ve chvíli, kdy nastanou (jen záznam,
  chování aplikace se nemění).

Ověřeno v nainstalované aplikaci (11. 11., build `8_i695Q3XeLFN_Q0EgIzp`): běžné zavření okna zapsalo `app.quit`,
`app.shutdown` a `app.exit` s kódem 0 a značka relace zmizela; po násilném ukončení stromu procesů zapsal další start
`app.previous_session_not_ended` s číslem a časem startu předchozího procesu.

Lokální výpisy pádů (`crashReporter`) zapnuté nejsou: výpis paměti může obsahovat rozšifrované klíče, což je
rozhodnutí vlastníka.
