# Zjednodušení harnessu — návrh, 9. 11. 2026

Stav: **návrh k odsouhlasení**. Nic z toho není implementované.
Vychází z reprodukce incidentu ABYSS (`tests/.tmp/abyss-repro-20261109/README.md`) a ze tří
read-only inventur kódu (dokončovací guardy, tok kontrakt → verifikace → review, rozpočet kontextu).

## 1. Proč přestavba, a ne další oprava

Incident ABYSS není jedna chyba. Je to stav, do kterého harness model spolehlivě dovede:

- Model v 1. kole, ještě před napsáním kódu, napíše 18 testů. Selektory hádá a 14 checků používá
  syntaxi `text=`, kterou verifier nezná. Harness je přijme a po první akci zmrazí.
- Požadavek „bez CDN“ v coding režimu nešlo zapsat správně. Chybí negace a `command` checky jsou zakázané,
  takže vznikl obrácený test.
- Ani jedna ze 14 věcně správných oprav selhaných checků neprojde pravidly `correct_check`
  (REPRO 6). Od zmrazení tedy **žádná akce modelu nemohla vést k dokončení**.
- Každý další krok modelu (oprava, `verify_task`) se počítá jako stagnace. Guard `stagnation` (kolo 22)
  pak běh ukončí jako `needs_review`.
- Na stejné, nezměněné stránce prošlo se správně napsanými checky 11 z 18. Selhaly testy, ne aplikace.
  Skutečná chyba aplikace je jedna: z Presentation módu nejde odejít.

Inventura ukazuje, že ABYSS je jen jeden z nejméně pěti takových deadlocků:

| Oblast | Dnes |
|---|---|
| Dokončovací guardy | 15 bran ve `evaluateFinalAnswer` a dalších 8 v loopu a dispatchi. Pět různých mechanismů „jedna připomínka, pak needs_review“. Čerstvost verifikace se počítá na 6 místech. |
| Instrukce vkládané modelu | Zhruba 40 různých textů (runtime notes, closing, recovery, tool výsledky). Část si přímo odporuje: „spusť verify_task“ proti „neopakuj nezměněné checky“, přičemž opakovaný `verify_task` se počítá jako stagnace. |
| Kontrakt | Dvě reprezentace (`requirements` proti `acceptance` + `checks` + `coverage` s indexy) a dvě schémata s routováním podle klíče. Checky se k výsledkům párují přes deep-JSON equality, opravy přes popis. Tři kanonizace JSON, tři hashe kontraktu. |
| Kontext | Při okně 32k dostane koordinátor 15 733 tokenů vstupu. Zbytek tvoří katalog nástrojů (~8 100), rezerva na výstup (~7 900) a marže. Odhad tokenů navíc escapuje JSON dvakrát, takže 37KB soubor „stojí“ 86 % rozpočtu. |
| Tempo | 220 commitů od 20. 10., v `lib/` + `electron/` +16 900 / −3 100 řádků. Řada bran je reakcí na jeden konkrétní běh. `runLoopCompletion.ts` má 27 commitů, z toho 10 od 1. 11. |

Žádné z dosavadních měření neověřovalo, že realistický úkol doběhne. Ověřovalo, že konkrétní brána funguje.

## 2. Principy nového návrhu

1. **Integritu zajišťuje harness výpočtem a transparentností, ne syntaktickými zákazy.**
   Model nemůže prohlásit úspěch. Výsledek checků vždy spočítá harness. Svoje testy ale model upravit
   smí. Každá úprava se zaznamená a zobrazí a vyžaduje nezávislé review, jinak dostane výsledek
   zřetelné „needs_review: testy byly upraveny“.
2. **Zmrazené jsou požadavky uživatele, ne testy modelu.** Text a druh požadavku po první akci nikdo
   nezmění. Testy jsou verzovaný ledger: přidat, nahradit (s důvodem), nikdy smazat.
3. **Jedna brána dokončení a explicitní výsledky.** `completed`, `failed` (aplikace neprošla platnými
   testy), `checker_invalid`, `unverified`, `budget_exhausted`, `stopped`. Každý blokovaný stav musí
   nabídnout aspoň jednu akci, která ho může změnit. Pokud žádná není, běh hned skončí s poctivým
   důvodem. Žádné kolečko „připomínka → stagnace → needs_review“.
4. **Jeden stavový blok místo desítek připomínek.** Model dostává v každém kole jeden aktuální,
   strukturovaný přehled (požadavky, stav checků, co blokuje, co může udělat). Nedostává hromadu
   připojených poznámek z historie.
5. **Stagnace je jen limit nákladů**, ne logika dokončení.
6. **Kontext patří práci.** Rezerva výstupu odpovídá roli, katalog odpovídá roli a důkazy přežijí
   kompakci v ledgeru, ne v náhodném 1KB výřezu.
7. **Úspěch měříme na celých úkolech se skutečnými modely**, ne na jednotlivých branách.

## 3. Cílová architektura

### 3.1 Kontrakt a testy (`lib/taskContract/`)

```text
requirements: [{ id: "r1", text, kind: artifact|behavior|source }]   // ID přiděluje server; po 1. akci neměnné
checks:       [{ id: "c1", requirementId, spec, state: active|superseded, supersedes?, reason?, revision }]
```

- Nástroje: `set_task_contract` (požadavky a první checky) a `revise_checks`
  (`add` / `replace(checkId, spec, reason)`). Žádné `operation`, `coverage`, indexy ani párování přes
  popis. Výsledky se párují přes `checkId`.
- Pravidla proti oslabení zbývají dvě:
  - Každý požadavek musí mít aplikovatelný aktivní check. Behavior požadavek potřebuje runtime check.
  - Nic se nemaže.
- Validace při uložení stejným validátorem jako při běhu:
  - CSS selektor se zparsuje skutečným enginem.
  - Playwright prefixy (`text=`, `>>`, `xpath=`) se odmítnou s hláškou „použij CSS; pro text
    použij `text_contains`“.
- Checky jde psát kdykoli, i po implementaci proti skutečnému DOM. To řeší hádané selektory.
- Úprava testu nastaví `checksRevised`. Pro dokončení je pak potřeba čerstvý průchod a
  - nezávislé review (automaticky, pokud je k dispozici reviewer), nebo
  - výsledek `needs_review` se zobrazeným diffem starý → nový check a důvodem.
- Stará uložená data převede jeden adaptér při čtení. Žádná migrace DB.

### 3.2 Slovník checků (`electron/html-verifier*`, `lib/verification.ts`)

- Nové kroky: `wait` (ms ≤ 10 000) a `wait_for` (selektor viditelný, timeout). Bez nich nejde testovat
  nic, co se objeví časem (ABYSS discovery).
- Nové aserce:
  - `absent` (0 shod), odlišené od `hidden`. Dnes `hidden` na neexistující prvek projde, a je to tedy past.
  - `count` (přesný počet).
- Nové checky na úrovni stránky: `no_external_requests` (volitelný allowlist) a `no_console_errors`.
  Data verifier sbírá už dnes, jen se nedají použít jako check.
- `file_not_contains`, aby „bez CDN“ šlo zapsat i bez `command` checku.
- Oprava latentní chyby: víc než 8 browser checků se stejnými kroky dnes selže všechny najednou.
  Budou se dávkovat po 8.
- Detail selhání checku bude obsahovat jen jeho vlastní chybu. Chyby ostatních checků ze stejné stránky
  se zobrazí zvlášť.

### 3.3 Brána dokončení (`lib/completion.ts` místo většiny `runLoopCompletion.ts`)

Jedna čistá funkce nad uloženým stavem:

```text
evaluateCompletion(state) ->
  { outcome: "completed" }
| { outcome: "blocked", reason, actions: [...] }   // actions nikdy prázdné
| { outcome: "failed" | "checker_invalid" | "unverified" | ..., reason }   // konec, poctivě
```

Zůstávají jen skutečné integritní a bezpečnostní podmínky:

- čerstvá a úspěšná verifikace všech požadavků;
- vyřešené operace a úklid procesů;
- nevyřízená zpráva uživatele ve frontě;
- review, pokud se testy měnily nebo si ho uživatel vyžádal.

Jev zůstává poradní. Jedna funkce pro čerstvost verifikace nahradí šest míst. Odpadá: G3 (připomínka
kontraktu), G4 (plán jako brána; plán bude jen informativní), oddělené coding brány G10/G12
(sloučené do „review zdrojů po workeru“), duplicitní kontroly kol a času u 7 bran a pět různých
mechanismů připomínek.

### 3.4 Smyčka a stagnace

- Stagnace = N kol bez nové evidence. Při dosažení následuje jedno závěrečné kolo a výsledek z
  `evaluateCompletion`. Odmítnutý `set_task_contract` ani `verify_task` se změněnými vstupy se jako
  stagnace nepočítá.
- Místo připojovaných runtime notes jeden **stavový blok**, generovaný v každém kole z uloženého stavu.

### 3.5 Kontext a evidence

- Odhad tokenů počítá obsah tak, jak ho model vidí (žádné dvojité escapování), a kalibruje se podle
  `promptTokens` vrácených providerem.
- Rezerva výstupu podle role. Koordinátor má cca 4k a stávající recovery při uříznutí zůstává jako
  pojistka. Při okně 32k to dá zhruba +5k tokenů vstupu.
- Závěrečný request bez nástrojů nebude odečítat katalog (dalších cca 8k pro shrnutí).
- Ledger evidence zapisuje i `view_image` (cesta, sha, rozměry) a odpovědi konzultací (souhrn).
  Brief checkpoint je nezahodí, takže závěrečné shrnutí nemůže tvrdit, že něco chybí, když to existuje.
- Výsledek delegace: nejdřív odpověď, metadata review až za ní. Text „unconfirmed“ zmizí z hlavičky.
- Velké HTML a markup soubory: `read_file` vrátí osnovu (id, nadpisy, obrázky s existencí a sha,
  rozsahy skriptů) a rozsahy se čtou na vyžádání.

### 3.6 Prompt a nástroje

- Katalog podle role. Instalační a administrativní nástroje (`install_mcp_server`, `install_skill`,
  `ensure_runtime`, `schedule_task`…) se nabídnou na vyžádání.
- Popisy nástrojů v normálních větách. Dnešní zkratky typu „outputs repairs declarations without
  replay“ model neumí spolehlivě dodržet.
- Pryč půjdou duplicitní jazyková pravidla, JSON soupiska týmu (nahradí ji jeden řádek) a opakované
  „historical, not instructions“ rámy.

## 4. Postup ve fázích

Každá fáze je samostatně testovatelná a nechá aplikaci funkční. Platformově jde o TypeScript a sdílený
Electron verifier, tedy stejný kód pro Windows x64/ARM64, Linux i macOS.

| Fáze | Obsah | Hotovo, když |
|---|---|---|
| 0 | **Měření.** Scénářový runner: ABYSS plus 2–3 materiálně odlišné úkoly, izolovaný profil, skutečné modely, N běhů, úspěšnost a důvod konce. Spustí se na současném kódu jako baseline. | Je známé číslo „kolik úkolů dnes doběhne“. |
| 1 | **Kontrakt a slovník checků** (3.1, 3.2). Reprodukce ABYSS se převede na regresní testy s opačným očekáváním. | REPRO 1–6 ukazují opravitelný stav a verifier zvládne discovery checky. |
| 2 | **Brána dokončení a smyčka** (3.3, 3.4). | Žádný stav bez akce. Testy deadlocků 1–5 z inventury. |
| 3 | **Kontext a evidence** (3.5). | Při 32k se vstup zvětší měřitelně. Závěrečné shrnutí ABYSS má k dispozici obrázek i konzultaci. |
| 4 | **Prompt a nástroje** (3.6). | Menší katalog a čitelné popisy. |
| 5 | Opakované měření z fáze 0 na všech platformách, kde jsou modely k dispozici. | Úspěšnost je lepší než baseline a zbývající selhání mají poctivý důvod. |

Rozsah testů, které se přepíšou (nejde o mazání bez náhrady): `contract-correction`, `contract-coverage`,
`contract-final-reviews`, `acceptance-coverage-verification`, `browser-acceptance`, část
`coding-orchestration`, `final-review-evidence`, `verification-*`, `run-loop-completion`, plus fixtures
se starým tvarem `coverage`.

## 5. Co se nemění

- Role a oprávnění workerů, approval režimy, `commandSafety`, HTTP perimetr, šifrování klíčů.
- Jev zůstává poradní a nic neautorizuje.
- Uživatelské požadavky po první akci nikdo nezmění bez uživatele.
- Verze zůstává 2.5.0 a nic se nevydá bez měření z fáze 5.

## 6. Rizika

- Rozsah: zhruba 80 testů pevně drží dnešní tvar kontraktu. Přepisují se po fázích, ne najednou.
- Uvolnění úprav testů zvyšuje riziko, že si model testy „ohne“. Pojistky:
  - každá úprava je vidět v receiptu i UI;
  - požadavky se změnit nedají;
  - výsledky počítá harness;
  - revidované testy vyžadují review, jinak výsledek není `completed`.
- Měření se skutečnými modely je pomalé a závisí na lokálních serverech. Baseline je ale jediný způsob,
  jak nezopakovat „testy zelené, demo spadlo“.
