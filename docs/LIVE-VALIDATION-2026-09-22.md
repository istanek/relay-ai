# Ověření lokálního kandidáta 1.0.4-rc.1

Windows x64, 22. 9. 2026. Tento záznam rozlišuje skutečné modelové úlohy,
nativní mechanické kontroly a deterministické regrese. Žádný fixture provider
se nepočítá jako důkaz schopnosti modelu. Původní instalace, účet a neúspěšný
vizualizér zůstaly zachovány. Živé úlohy používají oddělené profily a workspaces.

## Skutečné modelové a servisní běhy

| Kontrola | Výsledek a rozsah důkazu |
| --- | --- |
| Lokální model | Produkční loader spustil existující x64 CUDA llama.cpp a skutečný Qwen3.8-27B-UD-Q4_K_M, 32k context, na testovacím portu 18345. Nejde o ARM runtime ani náhradní cloudový model. |
| Nová programovací úloha | Qwen vytvořil `summarize.mjs`, spustil původní `verify.mjs` a `verify_task`. Osm nezávislých kontrol prošlo za 25 s; vstupy, checker a kontrakt zůstaly nezměněné. `tests/.tmp/live-small-code-UyyGFx/proof.json`. |
| Oprava starého vizualizéru | Tři skutečné Continue na samostatných kopiích původního selhání. První dvě vyčerpaly 24 kol (161 a 181 s). Poslední po jedné korekční instrukci zastavila opakované čtení jako `needs_review` za 57 s. HTML se neopravilo. **Úloha nadále selhává**, i když nový guard správně brání falešnému dokončení. `live-recovery-ast4PV/recovery-report.json`, další kopie pod `tests/.tmp/live-recovery-*`. |
| Google služby ve finálním buildu | Skutečné Gmail, Drive a Calendar API prošly. Gmail search + read thread fungovaly; protokol obsahuje jen počty a statusy. Použita pouze oddělená kopie zašifrovaných přihlašovacích údajů s nativním DPAPI. |
| Google nastavení ve finálním buildu | Uložení a znovuotevření bot grants prošlo. Skutečný OAuth refresh při neuložené změně grantů tuto změnu nezahodil. Původní settings a zašifrované credentials zůstaly stejné. |
| Spark + Gmail ve finálním buildu | Skutečné `/api/chat`, lokální Qwen, dvě kola, jeden úspěšný `gmail_search`, odpověď pouze počtem výsledků. Žádný cloudový model nedostal mailová metadata. `tests/.tmp/final-google-1.0.4-rc.1.log`, `live-settings-google/proof.json`. |
| Skutečný coding v distribuovaném balíčku | x64 `1.0.4-rc.1` spuštěn z kopie mimo checkout. Qwen vytvořil program a prošel osmi původními assertions; 33,9 s inference. Stejné vstupy a checker, skutečný serverový task/usage/operations, žádná nejistá operace. V běžícím UI viditelný dohled, pracovní i zelený dokončený indikátor. `tests/.tmp/packaged-live-code-1790030711079/proof.json`. |
| Nové generování obrázku přes placené API | Neprovedeno. Dřívější automatická kontrola schválení požadovala konkrétní souhlas s potenciálně účtovaným image requestem; nebyl obcházen. Důkaz o nové cloudové generaci proto chybí. |

## Nativní kontroly bez modelových simulací

- Windows Job Object: skutečný příkaz i odpojení potomci se ukončili při běžném
  dokončení, Stop, timeoutu i pádu vlastníka. Sedm samostatných testů včetně
  odmítnutí spuštění při nedostupném helperu. Proof:
  `tests/.tmp/windows-job-proof/proof.json`. Job Object není OS sandbox a
  nezahrnuje práci spuštěnou přes externí systémové služby.
- Finální Electron/Next: bez session tokenu zamítnuty stránky a API včetně
  chat, stop, approval, export a delete; s nesprávným Host/Origin rovněž.
  Skutečné oprávněné create/read/delete/upload prošly. Ostatní browser session
  autentizaci nezdědila. `tests/.tmp/native-http-perimeter-1790030129572/proof.json`.
- Nativní HTML verifier: skutečná JS chyba, nekonečný script, pokus o síťový
  požadavek a soubor mimo root byly zachyceny. Příjemce síťových pokusů nedostal
  žádný request. Skryté kontrolní okno se uklidilo. Ověření syntaxe a načtení
  samo neprokazuje veškeré požadované chování stránky.
- About z finálního buildu ukazuje `1.0.4-rc.1` a požadovaný kredit. Skutečný
  export, preview importu a potvrzený import botů prošly také v Google testu.
- Finální místní UI: otevřen skutečný dříve vygenerovaný `visualizer.html`,
  následně přes UI smazána kopie původního úkolu; plán i náhled zmizely, API
  vrátilo 404. Původní databáze měla nezměněný hash. Save fungovalo při 800×480.
  `tests/.tmp/real-local-ui-1790030216164/proof.json`.
- Nativní schránka: aktuální schránka neobsahovala obrázek, proto test nebyl
  proveden a schránka nebyla změněna. Samostatně prošel syntetický
  ClipboardEvent → skutečný upload PNG a zachování rozepsaného textu.
  To není důkaz fyzického Ctrl+V ani nativního paste obrázku.
- Export/import: skutečný download, klávesnicový file chooser, chybný JSON,
  potvrzený import a 400px layout prošly. V tomto čistě UI testu poskytl pouze
  katalog modelů místní fixture server, bez inference.
  `tests/.tmp/ui-settings-transfer/proof.json`.
- Zabalená x64 aplikace mimo checkout: nativní šifrované úložiště, rasterizace
  PDF, DOCX/text upload a negativní HTTP autentizace prošly. Samostatný smoke
  chat zde používal výslovně fixture provider; skutečná modelová úloha má
  vlastní výše uvedený důkaz. `tests/.tmp/ui-packaged/x64-proof.json`.

## Závěrečné automatické kontroly

Finální sada: **443/443 PASS**, nula skipped, 80,1 s. TypeScript, produkční
Next build, bundle a kontrola whitespace prošly. Úplný protokol je
`tests/.tmp/final-tests-1.0.4-rc.1.log`.

První běh odhalil dva zastaralé testovací vstupy: 12k kontext už nestačil na
rozšířené skutečné tool schema a starý konstantní PNG nebyl korektně dekódovatelný.
Fixture pro kompakci používá 16k a stále ověřuje skutečnou kompakci, úplné skupiny
i celkový limit; image fixture nyní vzniká skutečným PNG encoderem. Další běh
odhalil závod pouze při úklidu již prokázaně ukončeného Windows procesu;
test nyní čeká na `close` a bounded uvolnění CWD. Liveness assertions nebyly
oslabené. Produkční zdroje se kvůli těmto opravám fixtures neměnily.

První skutečný packaged coding run dokončil úlohu za 35 s, ale jeho driver
neotevřel Run details, proto neprokázal viditelnost dohledu a zůstal označený
`passed:false`. Driver byl opraven na normální otevření detailu uživatelem;
druhý skutečný běh prošel včetně tohoto UI kroku. Původní důkaz není přepsaný.

Po živých testech byl pouze testem vlastněný llama.cpp server na portu 18345
ukončen produkčním `stopLocalServer`; launcher skončil s kódem 0. Původní PID
64516 ani listener portu už neexistoval. Testovací aplikace byly zavřeny.

## Nové hranice ověření

Před dokončením se kontrolují podporované skutečně vytvořené artefakty i tehdy,
když model nevytvořil kontrakt. Rozbitý JSON v HTML nemůže projít jen díky
`file_exists`. Verifikace ukládá hash současných souborů; pozdější změna důkaz
zneplatní. Malé zdrojové soubory mají také neměnnou kopii evidence. Kontrakty se
po první akci nesmějí zeslabit. Explicitní Continue kontroluje původní kritéria
a soubory téhož úkolu; nový textový úkol nepřebírá chyby nesouvisející starší práce.

Deterministické testy těchto případů používají řízené modelové odpovědi, skutečné
lokální soubory a skutečné parsery. Doplňují živé běhy; nejsou za ně vydávány.

## Omezení před instalací

- Native ARM64 nebylo možné spustit na tomto x64 hostu. Samotný ARM build a
  kontrola PE architektury jsou pouze strukturální ověření.
- Není ověřen interaktivní NSIS install/uninstall nad uživatelovou instalací.
  Testy zabalené aplikace používají oddělený adresář a profil.
- Náročná obnova poškozeného vizualizéru zůstává neúspěšná. Menší úspěšná úloha
  tento výsledek nemění.
- Nejistá externí operace ponechá konzervativní zámek workspace; neexistuje
  univerzální bezpečné tlačítko, které by bez důkazu prohlásilo takovou operaci
  za ukončenou. Smazání chatu tuto evidenci nesmí odstranit.
- Úplný DAG zapisujících specialistů, univerzální klasifikace všech dat,
  finanční sazebník a revokace všech odvozených lessons nejsou součástí kandidáta.
  Přesný rozsah je v [implementační zprávě](ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md).

## Lokální distribuční soubory

Sestavení `node scripts/release.mjs --win` skončilo úspěšně. Zdrojové změny
jsou uložené v lokálním commitu `7799aa3`. Instalovaná aplikace nebyla nahrazena,
instalátory ani větev nebyly zveřejněny do GitLabu nebo GitHubu.

| Varianta | Velikost v bajtech | SHA-256 |
| --- | ---: | --- |
| Windows x64 | 172326083 | `cae3636f828a25dbce0cff220cbd3c65d7ae07ee5035f3bd8d56894dc9afa5dd` |
| Windows ARM64 | 163974360 | `a3ede4516df83bc9ba4e8df02e80deb3fb099f2d765a0b7f806da1d192fa0960` |

Obě varianty jsou v `dist/RTX-Spark-AI-1.0.4-rc.1-windows-<arch>-setup.exe`.
`dist/SHA256SUMS.txt` umožňuje ověřit právě tyto lokální soubory.

Závěrečný strukturální audit obou variant **PASS**:

- x64: aplikace PE `8664`, všech 10 distribuovaných DLL/NODE odpovídá x64,
  všech 17 437 souborů payloadu odpovídá manifestu SHA-256.
- ARM64: aplikace PE `aa64`, všech 10 DLL/NODE odpovídá ARM64,
  všech 17 436 souborů odpovídá manifestu.
- Canvas 1.0.9 a sharp 0.35.4 odpovídají lockfile, SHA-512 stažených archivů
  a skutečným distribuovaným bajtům. Do aplikace se nedostal x64 addon místo ARM.
- Jedinou výslovně kontrolovanou výjimkou je společný 32bitový
  `resources/elevate.exe`, který electron-builder přidává k NSIS balíčkům obou
  architektur. Jeho přesný hash odpovídá uloženému NSIS helperu; nejde o
  aplikační runtime. Instalátory jsou per-user s `allowElevation:false`.
- Skutečné instalační EXE prošly `7z t` jako NSIS archivy, exit 0, a jejich
  hashe odpovídají `SHA256SUMS.txt`. Neproběhla instalace, extrakce do systémových
  složek ani změna registru. Nativní ARM běh tím není prokázán.

Úplný důkaz: `tests/.tmp/release-arch-proof.json`.
