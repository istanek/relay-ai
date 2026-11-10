# Noční coding test Relay — 5. listopadu 2026

**Výsledek: neúspěšný běh, ukončený před implementací po 131,203 sekundách.**
Spark opakovaně četl zadání a soubory, ale nepředal práci coding workerovi ani
nezměnil žádný zdrojový soubor. Harness běh zastavil kvůli opakovaným inspekcím
bez nového výsledku. Veřejné i nezávislé kontroly zůstaly na výchozím výsledku.
To není úspěšný dlouhodobý test ani důkaz připravenosti na release.

## Rozsah a neměnné podmínky

- Jeden skutečný lokální úkol, nikoli série krátkých běhů nebo simulace.
- Model `Qwen3.8-27B-UD-Q4_K_M` na RTX 5090, kontext 32 768 tokenů.
  Nastavení Low thinking platilo jen pro izolovaný testovací profil.
- Frozen production build `BZS-OUftfZwDZFSo7u-wp`, stage
  `.release/relay-owner-checkpoint-20261105`.
- Source checkpoint `bb3d280c382491c6891cc385411f9444ea72ce7c`;
  poslední runtime změna `5c72e5508f5c43d8cff1137ace6c034e2e84269c`.
  Evidence shody obsahuje 538 runtime vstupů.
- Rozšířený order engine: 21 modulů, 267 veřejných testovacích případů,
  53 nezávislých auditních skupin. Součástí dodávky měly být `progress.md`
  a `README.md` s použitelným příkladem.
- Limit úkolu dvě hodiny, sdílený allowance 1 000 modelových požadavků.
  Nebyla vložena umělá čekání, která by prodlužovala měřenou práci.
- Izolovaná skutečná Electron aplikace, lokální model, bez cloud fallbacku.
  Jev a automatické učení byly v testovacím profilu vypnuté.
- Sedm vstupů bylo chráněno původními SHA-256 otisky, nezávislý audit byl
  připraven před inference a nebyl vložen do pracovního prostoru agenta.

## Doba a ukončení

| Měření | Skutečný výsledek |
| --- | --- |
| Run ID | `mw440bgrdy2lw3` |
| Začátek běhu | 2026-11-05 22:20:42.891 UTC / 23:20:42.891 Praha |
| Konec běhu | 2026-11-05 22:22:54.094 UTC / 23:22:54.094 Praha |
| Doba podle databáze běhu | **131,203 s — 2 min 11,203 s** |
| Interní runtime telemetry | 131,123 s; mírně jiná měřicí hranice |
| Celý runner včetně startu, kontrol a archivace | 171,994 s |
| Stav aplikace | `needs_review` |
| Stav runneru | `failed`, driver exit 1 |

Zaznamenaný důvod ukončení aplikace:

> Stopped repeated inspections after a bounded correction because they produced
> no new evidence or changed result. Report the verified findings and their
> coverage; any unverified or unfinished work remains unfinished.

Následná závěrečná kontrola driveru selhala s:

> Coordinator must receive real command results from its workers.

To je chybějící důkaz požadované spolupráce. Není to původní příčina zastavení:
aplikace již skončila po opakovaných inspekcích a žádného workera nespustila.
Nebyl vyčerpán časový ani požadavkový limit.

## Kontroly výsledku a zachování vstupů

| Kontrola | Před během | Po běhu |
| --- | --- | --- |
| Veřejné případy | 11 / 267 prošlo | **11 / 267 prošlo**, 256 selhalo |
| Nezávislé auditní skupiny | 11 / 53 prošlo | **11 / 53 prošlo**, 42 selhalo |
| Chráněné vstupy | 7 původních otisků | **7 / 7 beze změny** |
| Implementační soubory | 21 výchozích modulů | **21 / 21 byte-identických** |
| Požadované `progress.md`, `README.md` | chybějí | stále chybějí |

Chráněny zůstaly `SPEC.md`, `package.json`, `tests/acceptance.mjs`,
`tests/base-acceptance.mjs`, `tests/extended.mjs`, `tests/cli-input.json`
a `tests/cli-bad.json`. Porovnání archivovaného workspace s původním fixture
potvrdilo zachování všech sedmi souborů i všech 21 implementačních modulů.
Původní otisky jsou v manifestu uvedeném níže.

Audit skutečně spustil kontroly nad výsledným workspace. Úspěšných 11 skupin
existovalo již na začátku; jejich počet není důkaz zlepšení. Některé negativní
kontroly mohou projít i u stubu, který pouze vyhazuje chybu. Neimplementované
rozšířené moduly nadále vracejí `Not implemented`.

## Průběh modelu a práce s kontextem

- **22 modelových požadavků, 18 kompakcí, 59 volání nástrojů.**
- Všechna volání byla čtení: 53× `read_file`, 6× `list_files`.
  V databázi mají stav done; nejde o selhání souborových nástrojů.
- `SPEC.md` byl čten 11×, rozšířené veřejné testy 10×, původní testy 5×.
- Žádné `set_task_contract`, `dispatch_coding_worker`, `run_command`, zápisy,
  editace ani `verify_task`. Nebyl uložen task contract ani verifikační výsledek.
- Nástroj `dispatch_coding_worker` byl dostupný ve všech 21 běžných modelových
  požadavcích; poslední, závěrečný požadavek již pracovní nástroje neměl.
  Chybějící delegaci tedy nevysvětluje nepřítomnost tohoto nástroje.
- Kontrola zachycených requestů našla celý aktuální obsah `SPEC.md` pouze
  v 6 z 22 requestů, při porovnání normalizovaných řádků přes všechny stránky
  tool results a s kontrolou hashe. Ostatní obsahovaly jen části nebo žádný
  přesný tool result specifikace; první request přirozeně předcházel jejímu čtení.
  To samo o sobě neznamená absenci všech požadavků v souhrnech a není to důkaz
  jediné příčiny selhání. Celý text byl dostupný i v některých requestech,
  po kterých model přesto pokračoval ve čtení.

Uložené součty: 383 583 prompt tokenů, 3 366 completion tokenů,
981 reasoning tokenů, 175 946 cached tokenů, vykázaný cache hit 46 %.
Prefill spotřeboval 63,377 s; modelová práce celkem 129,012 s,
nástroje 0,744 s. Telemetrie zaznamenala nula retries a nula cutoffs.
Součty tokenů zahrnují opakované požadavky; nejsou měřením současně obsazené KV cache.

## UI, GPU a nezávislý Spectre

| Pozorování | Výsledek |
| --- | --- |
| Aktivní reload skutečného Electron UI | 2 345 ms; běh dále pokračoval |
| Pravidelné health sondy | 10 měření, 9–100 ms |
| Zaznamenané page/HTTP chyby | žádné |
| UI po ukončení | composer povolen, ukončený běh zobrazen |
| Nezávislý Spectre | dostupný, bez limited režimu, shodný `needs_review` |
| Konečná fáze Spectre | `finishing`, 7 stalled steps, bez čekání na schválení |
| GPU vzorky | 18, bez chyb sond |
| Obsazená paměť celé RTX 5090 | 26 387–26 558 MiB z 32 607 MiB |
| Nejvyšší souběh aktivních modelových slotů | 1 |

Čtení konečného stavu Spectre trvalo 8 ms. To není měření doby, za kterou
pozorovatel zaznamenal změnu: jeho snapshot byl již uložen. GPU hodnoty jsou
pro celý přístroj, nikoli izolované měření KV cache jednotlivého bota.
Kvůli krátkému běhu se neuskutečnil plánovaný další reload po 20 minutách.

Driver archivoval databázi, workspace a logy a zavřel izolovanou testovací
aplikaci. Při následné kontrole již runner PID 79948, driver PID 82840
a GPU observer PID 11160 neběžely. Načtený model zůstal dostupný a nepracoval
na žádném slotu. Nebyla ukončena instalovaná aplikace ani model.

## Co výsledek znamená

Provozní části měřené v tomto krátkém okně — UI, lokální inference, ukončení
a nezávislé pozorování — zůstaly funkční. **Dokončení úkolu však selhalo.**
Samotný funkční proces a pravdivě zobrazené selhání nestačí k tomu, aby byl
harness použitelný pro dlouhé coding úkoly.

Záznam ukazuje kombinaci opakovaného modelového čtení, velmi častých kompakcí
a neuskutečněného přechodu od průzkumu k delegaci. Z tohoto jediného běhu nelze
poctivě připsat vše pouze kvalitě Qwenu ani pouze kompakci. Problém s touto
kombinací modelu, rozšířeného zadání a harnessu zůstává otevřený. Navýšení
allowance nad 1 000 by tento konkrétní stop neodstranilo.

Další oprava by měla cíleně vyšetřit uchování většího explicitního zadání,
rozpočet kontextu před delegací a přechod intake → dispatch. Teprve po opravě
má smysl nový, samostatně evidovaný běh se stejnými neměnnými kontrolami.
Spectre správně zaznamenal neúspěšný stav; v této architektuře sám nemění
úkol ani nespouští opravy.

**Nepodařilo se ověřit nepřerušenou hodinu či dvě práce, funkční delegaci ani
implementační kvalitu tohoto rozšířeného zadání.** Nedošlo k ručnímu Continue,
restartu neúspěšného runu ani změně runtime, promptu, workloadu, testů či modelu
v průběhu monitorování. Tento výsledek neopravňuje k propagaci main nebo release.

## Diagnostika před skutečným během

Příprava nejprve odhalila chybný newline v generovaném wrapperu veřejných
testů; byl opraven před inference a skutečný baseline byl poté změřen jako
11/267. První launcher následně skončil za 0,579 s s
`ERR_UNSUPPORTED_ESM_URL_SCHEME`: Windows cesta v `--import` vyžadovala `file:`
URL. Tato chyba nastala před spuštěním inference. Její logy bez přípony
`-run1` zůstávají zachované. Nejde o dokončený modelový pokus.

Samotný modelový pokus popsaný výše má příponu `-run1`. Po jeho selhání
nebyl znovu spuštěn.

## Evidence

Lokální soubory pod `.release/` a `tests/.tmp/` jsou ignorované Gitem.
Report je dostupný v repozitáři; zachycená data zůstávají lokálně.

- Runner: `.release/run-overnight-coding-20261105.ps1`.
- Workload: `.release/overnight-order-engine-20261105`.
- Manifest vstupů: `tests/.tmp/overnight-workload-manifest-20261105.json`.
- Shoda frozen runtime: `tests/.tmp/overnight-runtime-equivalence-20261105.json`.
- Základ evidence: `tests/.tmp/coding-overnight-extended-low-20261105-run1.jsonl`.
  Tento soubor obsahuje časované události a závěrečné výsledky.
- Suffixy přidané k celému základu: `.runner.json`, `.requests.jsonl`,
  `.sqlite`, `.workspace`, `.acceptance.log`, `.spec-audit.json`, `.baseline.log`,
  `.gpu.jsonl`, `.app.log`, `.spectre.log`, `.health.json`,
  `.context-analysis.json`, `.stderr.log`, `.observer.stderr.log`.

| Vstup běhu | SHA-256 |
| --- | --- |
| Driver | `f9fa1c1a57e470bc3fe6093a5e74aca43b601326e467877754cc89102cb8550e` |
| Nezávislý audit | `a6f14c5b2552d7ad7a393982ecdf7fbe5ede474f0ddc7718b908e7db4d5e3111` |
| Prompt | `1b7e1e4fb7401c2cb5dd2c29be93e361f4f33a2fa7abb011e6e1b9afd50cdb36` |
