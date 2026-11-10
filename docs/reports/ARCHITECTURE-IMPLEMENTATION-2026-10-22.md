# Relay AI — sjednocení životního cyklu úloh

Tento dokument popisuje implementaci říjnového [auditu A01–A12](ARCHITECTURE-REVIEW.md).
Audit zůstává záznamem stavu před opravami. Změny jsou lokální, na větvi
`codex/chrome-handoff-2026-10-20`, nad základem `dea218f3710f915f1fc97866bdd46df51590f351`.
Nevzniká instalátor ani publikovaný release. Manifest zůstává `2.2.0-preview.1`;
konkrétní preview identifikuje BUILD_ID a otisk zdrojů.

## Základní pravidla

Spark koordinuje obsah práce. O tom, zda práce smí začít, pokračovat, zapisovat,
skončit nebo se zopakovat, rozhoduje serverový kód a SQLite. Výpadek pozorování
v UI není ukončení úkolu. Odpověď modelu „hotovo“ není důkaz vytvořeného souboru.

```mermaid
flowchart TD
  U[Send / Stop / Delete] --> C[Klientský příkaz se stabilním ID]
  C --> API[HTTP příjem a potvrzení]
  API --> DB[(SQLite: příkaz, run, zpráva, cancellation)]
  DB --> R[Run loop a pracovníci]
  R --> A[Admission: rozpočet, oprávnění, Stop, writer]
  A --> T[Nástroj nebo provider]
  T --> E[Evidence účinku a skutečných výstupů]
  E --> V[Ověření a receipt]
  V --> DB
  DB --> O[SSE + obnovitelný snapshot]
  O --> UI[Chat, Website, výsledek]
  DB --> X[Trvalý outbox mazání kopií]
```

## Co bylo změněno

| Audit | Implementace | Rozhodující moduly |
| --- | --- | --- |
| A01 | Rozlišení `not_dispatched`, `rejected`, `dispatched_unknown`, `succeeded` a nezávislého dokončení lokálního zápisu. Vyčerpaný budget před dispatch nevytváří neznámý vzdálený účinek. Ukončená image akce nedrží lokální writer pouze kvůli nejistému výsledku služby. | `operationEffects`, `imageGeneration`, `toolOperations` |
| A02 | Trvalé příkazy a fronta v SQLite. Stejné UUID se stejným obsahem nepřidá nový běh; jiný obsah se stejným UUID je konflikt. Přijetí runu, první zprávy a příkazu je jedna transakce. Převzetí queued zprávy do historie je atomické. | `userCommands`, `steering`, chat API |
| A03 | Stop se ukládá před abortem, zahrnuje potomky a kontroluje se při admission i v terminálním CAS. Stop před run ID vytváří tombstone příkazu. Klient si nevyřízený Stop pamatuje přes reload a znovu odesílá pouze Stop. | `runLifecycle`, `runs`, `runStop`, chat cancel API |
| A04 | Získání writeru a admission jsou před označením task action / zmrazením kontraktu. Odmítnutí obsazeným workspace nevytvoří falešnou rozpracovanou akci. | `toolOperations`, `tools` |
| A05 | Smazání DB historie a zápis záměru odstranit journal, paměťové exporty a požadované zálohy jsou atomické. Samotné souborové projekce jsou opakovatelné a pokračují po restartu. Selhání přepisu zálohy záměr nemaže. | `deletionOutboxSchema`, `deletionOutbox`, `dbBackup`, conversation API |
| A06 | Coding koordinátor nemůže implementovat libovolným shellem či mutujícím MCP. Pracovník implementuje; rodič kontroluje aktuální soubory a strukturovaná kritéria. Projektové kontroly jsou svázané s worker receipt a hashem vstupů. | `codingCapabilities`, `codingContract`, `codingVerification`, `tools` |
| A07 | Shell/MCP deklarují `outputs`, včetně `[]` pro akci bez souborových výstupů. Evidence ukládá skutečné cesty a hashe; deklarované výstupy vstupují do ověření a UI. Chybějící deklaraci lze doplnit bez zopakování původní akce. | `artifactRegistry`, `artifactVerification`, `verification` |
| A08 | Pozdější úspěch opravuje pouze odpovídající dřívější volání podle identity vstupu. Jiný úspěšný požadavek stejného nástroje nesmaže předchozí chybu. | `failureCorrelation`, `receipts` |
| A09 | Neobsluhovaný plánovaný úkol nečeká neomezeně na interaktivní souhlas nebo handoff. Čekání je omezené a další plánované úkoly mohou pokračovat. | `scheduledTasks`, `toolApprovals` |
| A10 | EOF ani neúspěšný snapshot nejsou považované za dokončení. Pozorování se obnovuje s omezeným backoffem. Nejasné HTTP 5xx se řeší dohledáním původního command ID; potvrzené přijetí platí i při následném selhání projekce. | `conversationClient`, `chatView` |
| A11 | Hlavní UI a Fixer používají společné mechanismy odeslání, obnovení, Stop a draftů. Pozdní chyba vrací jen odeslaný snapshot a zachovává nově rozepsaný text; opakovaný claim neduplikuje frontu. | `conversationClient`, `composerDraft`, obě chat stránky |
| A12 | Vlastník běhu má identitu procesu a OS čas vzniku; samotné znovu použité PID nestačí. Settings/Google mají revision CAS. Souborová konfigurace, klíče a DB nastavení mají obnovitelnou transakci. Obrazový vstup má omezenou modelovou reprezentaci. Diagnostika měří zpoždění event loop. | `processOwner`, `settingsRevision`, `configTransaction`, `googleWorkspace`, `attachmentNormalization`, `runtimeHealth` |

## Přijetí zprávy a obnovení spojení

1. UI vygeneruje command ID a uchová přesné tělo nepotvrzeného požadavku.
2. Server ověří identitu, vstup a konfiguraci. Potom v jedné DB transakci založí
   run, zprávu, attachment metadata a command record. Teprve toto je přijetí.
3. Při ztrátě odpovědi klient dohledá stejné ID. Opakovat smí jen stejný příkaz.
   Aktivní run ani dokončený run se tak nezduplikuje.
4. SSE slouží k rychlému pozorování. Po přerušení klient znovu čte serverový stav.
   Chyba transportu sama nevytváří falešný failed run.
5. Originály příloh jsou projekce po přijetí. Pokud jejich zápis selže, odpověď
   stále obsahuje přijaté command/run ID; klient nezačne nový pokus s jiným ID.

Fronta zpráv má stavy `queued`, `retained`, `consumed`, `withdrawn`. Claim
neničí poslední kopii. Po Stop zůstává neprovedený požadavek k explicitnímu
odeslání; automatické pokračování je zakázané. Explicitně odeslaný upravený
draft současně spotřebuje příslušná ID fronty.

Hlavní chat a Fixer ukládají rozepsané zprávy odděleně do sessionStorage daného
okna. Obnovený zrušený příkaz se uloží před odstraněním jeho pending záznamu;
command ID zabraňuje dvojímu přidání textu. Hydratace nepřepisuje uložený draft
prázdným počátečním stavem. To zaručuje běžný reload téhož okna, nikoliv obnovu
po zavření celé aplikace. Pokud velká příloha překročí limit úložiště, zůstane
editovatelná v paměti a UI přizná, že neuložený draft může reload ztratit.
Přísná obnova zrušeného příkazu v takovém případě pending záznam nezahodí.

## Stop a konec práce

Stop má dvě oddělené části: trvalý zákaz další práce a doručení abort signálu
živým lokálním procesům. Databázový zákaz platí i po pádu procesu. Pozdní
cleanup nesmí přepsat přijatý Stop na completed. Již dokončený run se zpětně
nepřepisuje; záměr Stop ale stále brání automatickému spuštění navazující fronty.

Když UI ještě nezná run ID, ruší podle command ID. Server vytvoří tombstone;
opožděný původní POST už nesmí úkol odstartovat. Pokud neprojde síťový požadavek
Stop, UI ukazuje nevyřízený stav a zkouší potvrdit pouze zastavení.

Nelze slíbit odvolání HTTP požadavku, který už vzdálený provider přijal, ani
vrácení již provedeného účinku. Zůstane pravdivá evidence případné nejistoty,
bez automatického opakování. U shellu/MCP se writer neuvolňuje jen podle přání
UI, dokud není potvrzeno ukončení lokálního zapisujícího procesu.

## Koordinátor, pracovníci a výsledek

Coding task odděluje implementaci a review. Spark není univerzální OS sandbox:
projektový test runner může spouštět kód projektu pod oprávněními uživatele.
Připnutí kontrol k aktuálním vstupům zabraňuje tichému použití zastaralé evidence;
neudělá z nedůvěryhodného projektu bezpečný program.

Výstup je registrovaný existující soubor s hashem, ne pouze cesta v textu
odpovědi. Shellové a MCP výstupy používají stejný mechanismus jako souborové
nástroje. Website v UI vychází z tohoto záznamu a ověření. Automatické screenshoty
z prohlížeče se nepovažují za dodaný web nebo dokument.

Splnění strukturovaného kritéria dokazuje právě toto kritérium. Neprokazuje
všechny možné vizuální, obsahové či přístupnostní vlastnosti webu. Neúspěšná
akce zůstává v receipt, dokud ji nevyřeší odpovídající nové volání.

## Mazání a nastavení

DB deletion je okamžitá transakce. Outbox uchovává pouze identifikátory potřebné
k úklidu; opakovaný požadavek nebo restart ho bezpečně dokončí. UI rozlišuje
smazanou historii a dosud neuklizené kopie. Workspace soubory nejsou mazáním
chatu automaticky odstraněné.

Settings editor posílá revision přečteného stavu. Starý plný formulář nevrátí
mezitím změněnou konfiguraci. UI umí sloučit nezávislé změny; skutečný konflikt
ponechá draft. Model a rozpočty se připínají k přijatému běhu nebo kořenovému úkolu.
Google přístupy a režim schvalování se kontrolují i živě během práce; uživatel
tak může změnit oprávnění i po zahájení úkolu.

Konfigurační transakce drží before-image a SQLite commit token. Po ukončení
procesu před commitem obnoví původní soubory; po commitu zachová novou verzi.
Obnova probíhá před spuštěním scheduleru a načtením klíčů. Chyba obnovy zabrání
startu se smíšeným stavem.

Journal kopíruje šifrované úložiště jako ciphertext. Pokud již původní
`config.env` obsahoval plaintext klíče, desktop šifruje celý journal, pokud je
OS služba dostupná. Při její nedostupnosti zachovává existující fallback
konfigurace; do journalu se nevypisují nově dešifrované klíče. Obnova byla
testována ukončením procesu, ne fyzickým odpojením disku při zápisu.

## Ověření a meze

Výsledky finálního sestavení a živých scénářů jsou vedené v samostatném
[validačním protokolu](ARCHITECTURE-VALIDATION-2026-10-22.md).
Jednotkové testy s řízeným providerem, skutečné procesové/DB testy a skutečná
volání cloudového modelu jsou v něm oddělené; počty překrývajících se sad se nesčítají.

Změny nevyžadují x64 specifické knihovny. Procesová identita má větve pro Windows,
Linux a ostatní Unix; žádná větev nenahrazuje ARM64 runtime variantou x64.
Nativní ARM64 hardware ale tento Windows x64 počítač nemůže ověřit.

Nejde o kompletní převod všech synchronních operací na samostatnou službu:
SQLite a některé malé souborové projekce zůstávají synchronní. Pomalejší
OS zjišťování identity je asynchronní a úklid historie mezi položkami uvolňuje
event loop. Google, X a každý lokální model nejsou tímto opraveným životním
cyklem automaticky nově certifikované; jejich autentizace, dostupnost a modelová
kvalita mohou selhat, aniž se ztratí uživatelský příkaz nebo vznikne falešný úspěch.

Diagnostika drží agregované zpoždění serverového event loop za aktuální a předchozí
minutu: počet vzorků, minimum, průměr, percentily a maximum. Měření má rozlišení
20 ms, neukládá chaty ani klíče a neblokuje ukončení procesu. Naměřené hodnoty
zahrnují vzorkovací interval; nejde o měření rychlosti modelu, GPU nebo rendereru.
