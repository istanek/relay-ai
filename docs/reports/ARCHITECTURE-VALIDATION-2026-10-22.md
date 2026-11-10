# Ověření architektonických oprav — 22. října 2026

Aktuální lokální náhled a navazující opravy limitů, obrázkového kontextu a sdílení
popisuje [novější protokol](LIMITS-CONTEXT-VALIDATION-2026-10-22.md). Níže zůstávají
výsledky předchozího sestavení V4; spouštěcí CMD nyní míří na novější náhled.

Tento protokol navazuje na [audit](ARCHITECTURE-REVIEW.md) a
[popis implementace A01–A12](ARCHITECTURE-IMPLEMENTATION-2026-10-22.md).
Záznamy níže rozlišují skutečnou modelovou inferenci, skutečný lokální běh
a automatizované testy s řízenými odpověďmi. Počty překrývajících se sad se nesčítají.

[Souhrnný finální důkaz](../../tests/.tmp/architecture-final-proof.json) kontroluje
shodu 490 runtime vstupů se sestavením, BUILD_ID všech živých scénářů, konečné
počty celé sady a existenci odkazovaných dokumentů.

## Co se spouští

| Položka | Hodnota |
| --- | --- |
| Větev / základ | `codex/chrome-handoff-2026-10-20` / `dea218f3710f915f1fc97866bdd46df51590f351` + lokální změny |
| Verze manifestu | `2.2.0-preview.1` |
| Sestavení | `.release/architecture-lifecycle-2026-10-22-v4/.next-check` |
| BUILD_ID | `TCHKqQhS8YoWjs6uZDZ2u` |
| SHA-256 runtime zdrojů ve stage | `81bb58ebd97199886eef531f3823047619edecc6f1fe70e72e0f06ef7c1a0dd6` |
| Nativní runtime | Windows x64, Electron 44.4.1 / Node 24.21.0 |
| Build runner | Host Node 22.22.3 |
| Spuštění | `Spustit-Relay-AI-Nahled.cmd` v kořeni repozitáře |

Stage obsahuje kopii zdrojů bez soukromé `.env.local`. Všech 490 runtime vstupů
v pracovním stromu odpovídalo kopírovaným vstupům. Jediná úprava konfigurace
stage izoluje Turbopack a file tracing do její vlastní složky. Identita sestavení
je v `.next-check/relay-build.json` a v
[`architecture-v4-build-proof.json`](../../tests/.tmp/architecture-v4-build-proof.json).
Next build, bundle a oba TypeScript projekty prošly. Nevznikl instalátor,
commit, push ani publikovaný release.

## Skutečný model a desktop

Driver: [`live-architecture-lifecycle.mjs`](../../scripts/live-architecture-lifecycle.mjs).
[Důkaz finálního V4 běhu](../../tests/.tmp/live-architecture-1792641857720/proof.json),
[log](../../tests/.tmp/live-architecture-v4.log),
[snímek skutečného UI](../../tests/.tmp/live-architecture-1792641857720/verified-website.png).

Použitý model byl `glm-5.3-flash` přes existující nakonfigurovaný endpoint.
Nešlo o test lokálního GGUF. Nebyly nahrazeny odpovědi modelu ani HTTP API.
Test kopíroval pouze potřebnou konfiguraci a šifrovací metadata do izolovaného
profilu, žádné osobní chaty. Kopie klíčů byla odstraněna a kontrolní součty
instalované konfigurace zůstaly stejné.

1. Skutečný model zahájil skutečný PowerShell příkaz. Přes UI byla přijata další
   zpráva do fronty; následoval skutečný výpadek transportu a reload.
2. Stop uložil cancellation a dosáhl terminálního stavu za **151 ms** v tomto
   konkrétním běhu. Fronta zůstala dostupná a nic se samo znovu nespustilo.
3. Uživatelův explicitní další Send dokončil nový běh; zpráva existovala
   v transcriptu právě jednou.
4. Samostatný coding task prošel skutečným tokem Mia → Spark review, včetně
   dokončeného pracovního běhu. Opakovaný POST se stejným command ID nevytvořil
   druhý rodičovský run.
5. Vznikl `architecture-proof.html`, prošel nezávislou verifikací a hash receipt
   odpovídal souboru. Po reloadu byl vidět blok Website, Open website a review
   zdroje. Soubor se skutečně načetl také v sandboxovaném BrowserWindow:
   obsah NIGHT COFFEE byl viditelný, konzole měla **0 chyb**.

Coding režim byl v testu zvolen explicitně. Tento běh dokazuje vykonání,
předání, review a doručení výsledku; není novým měřením úspěšnosti Jev routingu
na libovolném přirozeném zadání. Starší živé testy složeného požadavku,
redesignu a image Stop jsou v
[protokolu z 21. října](WORKSPACE-ROUTING-VALIDATION-2026-10-21.md).

## Stop před přijetím a skutečný spouštěč

[Souhrnný důkaz V4](../../tests/.tmp/architecture-v4-launcher-stop.proof.json),
[hlavní UI + Fixer](../../tests/.tmp/command-stop-ui-1792641873723/proof.json).

Driver zadržel odchozí chat request a po Stop ho propustil nezměněný do
skutečného API; nepodstrčil API odpověď. Hlavní chat i Fixer, včetně reloadu
Fixeru před potvrzením Stop, skončily takto:

- Opožděný původní POST dostal `409 command_cancelled`.
- SQLite obsahovala **0 nových runů a 0 nových zpráv**.
- Proběhl právě jeden původní chat POST, žádné automatické opakování práce.
- Draft zůstal zachovaný a nebyla zaznamenána chyba rendereru.

Přesný český CMD soubor spustil skutečné viditelné nativní okno. Po jeho skrytí
druhé spuštění obnovilo stejné HWND; oba launchery skončily kódem 0. Test měl
vlastní profil a neotevíral osobní historii. Důkaz je ve stage:
`tests/.tmp/local-launcher-1792641872070/proof.json`.

## UI, soubory, nastavení a Chrome

Driver [`ui-architecture-integration.mjs`](../../scripts/ui-architecture-integration.mjs)
volá skutečné aplikační API, PowerShell a stdio MCP. V této sadě nejsou modelové
požadavky: testovací driver připravuje úlohu přímo a nesmí být zaměňovaný za
autonomní úspěch modelu.

[Finální V4 důkaz](../../tests/.tmp/architecture-ui-1792641844541/proof.json) a
[log](../../tests/.tmp/architecture-ui-v4.log) potvrzují:

- Dva editory nastavení sloučí nezávislé změny; překryvný konflikt zachová draft
  i již uloženou hodnotu. Save v Settings i bot editoru zůstane dosažitelné
  při viewportu 800 × 480 CSS pixelů.
- Skutečný PowerShell a skutečný stdio MCP vytvoří HTML. Produkční registrace,
  verifikace, SQLite a UI nabídnou hashově svázaný Website výstup, zdroj a
  opětovné otevření. Tato worker verifikace používá compile fallback; skutečný
  browser rendering je samostatně doložený modelovým během výše.
- Delete now odstraní přesný chat a jeho artefaktové DB řádky. Renderer sleduje
  skutečné cleanup ID a po dokončení odstraní čekací hlášku. API vrátí 404 pro
  smazaný chat; jiný chat zůstane a hash HTML ve workspace se nezmění.
- Skutečné CDP offline, Send, Stop, reconnect a reload skončí v hlavním chatu
  **i Fixeru** s `accepted:false`, `cancelled:true`, beze změny počtu runů a
  zpráv. Vrácený neodeslaný text přežije reload. Stejný scénář ve V3 před
  opravou selhal v obou rozhraních:
  [původní důkaz](../../tests/.tmp/architecture-ui-1792641174530/proof.json).
- Dokončené úlohy zobrazují **Run history**; přítomný čas „Checking completion“
  zůstává pouze aktivní fázi. Historické neúspěšné kroky nejsou schované.

Screenshoty jsou v `tests/.tmp/architecture-ui-1792641844541/`; byly vizuálně
zkontrolované. Samostatný
[Chrome V4 důkaz](../../tests/.tmp/chrome-primary-1792642011433/proof.json) a
[log](../../tests/.tmp/architecture-chrome-v4-capture.log) potvrzují skutečné
spárování nezměněného rozšíření s odděleným profilem Chrome 156, zrušení pozvánky,
Keep versus explicitní Forget, guard bez modelu, klávesnici a úzké rozložení.
Nativní enumerace našla 12 zdrojů; žádný nebyl vybrán ani zachycen a názvy
uživatelských oken se neukládaly.

Mez Chrome kontroly: po pokusu o nativní přepnutí okna nebyl pozorovaný renderer
focus event, takže jeho listener byl navíc ověřen DOM událostí. To není důkaz
funkčního nativního přepnutí fokusu. Obě metody app-only screenshotu narazily
na osmivteřinový limit; Chrome PNG proto není vydávaný za hotový. Funkční
párovací a API kontroly prošly a integrační PNG výše ukazují hlavní ovládání.

## Automatizované a procesové kontroly

Úplná nativní sada je vedená v
[`architecture-full-native-v4.log`](../../tests/.tmp/architecture-full-native-v4.log).
**2 628 testů: 2 624 PASS, 0 FAIL, 4 SKIP, exit 0**, trvání 290,1 s.
Tři vynechané testy potřebují oprávnění pro Windows file symlinky; jeden je
určený pro POSIX změny oprávnění. Skutečné Windows junction testy prošly.
Testy zahrnují řízené provider odpovědi, aby opakovatelně pokryly konflikty,
timeouty a hranice budgetu; nejsou vydávané za živá volání služeb.

Předchozí plná V3 sada měla jedno staré očekávání, že Fixer odmítne také GET
`/api/backups`. Nyní je tento read-only endpoint potřebný pro sledování úklidu.
Test byl upraven tak, aby vyžadoval přístup k čtení a současně odmítnutí POST
pro tvorbu/obnovu záloh; cílených 33/33 i celá finální sada prošly.

Další přímo ověřené hranice:

| Hranice | Provedené ověření / důkaz |
| --- | --- |
| Proces a writer | Skutečné Windows Job/process tree ukončení, 17/17 cílených testů; `tests/.tmp/audit-native-process-fixtures.log` |
| Acceptance, Stop, obnovení UI | 57/57 cílených native kontrol; `tests/.tmp/audit-lifecycle-implementation.proof.json` |
| Settings / Google CAS / credential transakce | 163/163 cílených testů v `tests/.tmp/audit-settings-tests.log`; další skutečné ukončení procesu před/po commitu a recovery parser 5/5 v `tests/.tmp/audit-settings-final.log`. Žádné nové Gmail/Drive API volání v této sadě. |
| Paralelní chat POST a úklid | Reprodukováno 9 pass / 3 fail před opravou; po opravě 42/42 nad skutečnými soubory/SQLite/parallel image POST: `tests/.tmp/durable-review-{before,after}.log` |
| Modelový kontext | 47/47 prefix/boundary/HTML kontrol po zkrácení opakovaných popisů nástrojů. Původní 16k požadavky a minimální output limity nebyly snížené: `tests/.tmp/architecture-prefix-boundary-final.log` |
| Modelové přílohy / soubory | Normalizace skutečných obrazových dat, registry souborů a hashe, desktop ARM/x64 volby a Windows junction hranice; plná sada viz výše |
| Úklid v UI | 21/21 sdílených a 43/43 Fixer/cleanup kontrol; přesné cleanup ID, timeout a pozdní odpověď. Závěrečná politika GET/HEAD povolena, POST backup/restore odmítnut: 33/33 `tests/.tmp/architecture-backup-policy-final.log` |
| Drafty po Stop | 48/48 cílených testů se storage doubles pro quota/recovery hranice: [proof](../../tests/.tmp/architecture-draft-persistence.proof.json). Samostatný skutečný V4 UI běh výše dokládá reload obou rozhraní. Velké drafty při quota zůstávají v RAM s trvalým upozorněním; pending příkaz se před bezpečnou obnovou nezahodí. |
| Zaseknutí event loop | Skutečný blok JS 180 ms naměřen jako 180,224 ms. Skutečná minutová rotace, reset statistiky a přirozené ukončení procesu: [runtime-health-proof.json](../../tests/.tmp/runtime-health-proof.json), 16/16 společně s diagnostikou |

## Meze a reprodukce

Nejde o důkaz, že už nemůže vzniknout žádná chyba. Stop zabrání další lokální
práci; už odeslaný vzdálený požadavek nemusí jít vzít zpět. Pravdivý nejistý
výsledek se nesmí automaticky zopakovat. Obnova konfigurace byla testovaná
pádem procesu, nikoliv fyzickým odpojením napájení během diskového zápisu.

Nativní **ARM64 nebylo na tomto Windows x64 hostu spuštěno**. Architekturně
neutrální změny a existující platformové větve zůstávají zachované; není tu
nová závislost pouze pro x64. Lokální llama.cpp/GGUF, Gmail, Drive a X nebyly
v této finální sadě znovu živě volané. Samotné zachování jejich testů není
certifikace dostupnosti konkrétní služby nebo modelu.

Pro opakování v repozitáři:

```powershell
# Node >= 22.13; native sada používá přesně Electron runtime aplikace
node scripts/test.mjs --electron-node
node node_modules/typescript/bin/tsc --noEmit
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.checkjs.json

# UI kontrola používá vlastní profil, žádné modelové volání
$env:SPARK_BUILD_DIR = '.next-check'
$env:SPARK_PLAYWRIGHT_MODULE = (Resolve-Path node_modules/playwright/index.mjs).Path
node scripts/ui-architecture-integration.mjs .release/architecture-lifecycle-2026-10-22-v4

# Záměrně povolený skutečný provider test; může spotřebovat modelový kredit
$env:SPARK_LIVE_ARCHITECTURE = '1'
node scripts/live-architecture-lifecycle.mjs .release/architecture-lifecycle-2026-10-22-v4
```

Detailní lokální protokoly jsou v gitignored `tests/.tmp`; na jiném počítači
je nutné testy zopakovat, nikoliv očekávat přenos těchto souborů přes Git.
