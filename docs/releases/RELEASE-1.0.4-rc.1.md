# RTX SPARK AI 1.0.4-rc.1 — lokální kandidát

Verze připravená pro lokální ověření na základě hlášených chyb a review od
Clauda a MoA. Nevytváří nové veřejné vydání ani nemění dřívější release tagy.
Implementační commit: `7799aa3` na lokální větvi `fix/handoff-continuation`.

## Změny

- Trvalá identita úkolu, odpovědný bot, samostatné pokusy a sdílený limit
  modelových požadavků. Continue zachová schváleného specialistu, původní
  kritéria a dosavadní spotřebu; nový úkol zůstává samostatný.
- Předání mezi boty obsahuje pracovní kontext a pokračuje u příjemce.
  Dohled ukazuje stav skutečného úkolu a jeho pokusu, vlastníka a spotřebu.
- Obnova úkolu znovu spouští kontroly aktuálních souborů. Opakované čtení bez
  nových poznatků vede po omezené korekci k pravdivému `needs_review`.
- Kontroly skutečných JSON/HTML/obrázků, hashe artefaktů a neměnná evidence.
  Poškozený podporovaný soubor neprojde dokončením ani bez modelového kontraktu.
  Pro rozsáhlé úpravy je dostupná editace rozsahu řádků s povinným hashem.
- Jeden zapisující run pro překrývající se workspace. Trvalá evidence záměru
  a nejistého výsledku chrání před tichým opakováním akce po pádu.
- Windows příkazy používají Job Object pro ukončení běžných potomků; nativní
  HTML kontroly běží v oddělené relaci bez přístupu k lokálním API aplikace.
- Centrální autentizace lokálního HTTP serveru, ověřování Host/Origin a
  jednorázové souhlasy vázané na konkrétní akci a cílovou konfiguraci.
- Opravy Google Workspace grantů a jejich rozepsaných změn; přehlednější chyby
  při vypnutých API. Přímé Google nástroje fungují nezávisle na seznamu MCP.
- About s verzí a kreditem, formátování přenosu botů, odstranění zbylého plánu
  po smazání chatu, návazné opravy náhledů a nastavení botů.

## Instalátory

Výstupy v `dist/`:

- `RTX-Spark-AI-1.0.4-rc.1-windows-x64-setup.exe` — Intel/AMD Windows x64.
- `RTX-Spark-AI-1.0.4-rc.1-windows-arm64-setup.exe` — Windows ARM64.
- `SHA256SUMS.txt` a manifesty obou payloadů.

Nejde o 32bitové x86. Na tomto hostu se spouští a ověřuje x64 aplikace;
ARM64 build je ověřen strukturálně, nikoli spuštěním na skutečném ARM zařízení.
Instalátor se za uživatele nespouští nad jeho existující instalací.

## Výsledky a známé limity

Přesné skutečné běhy a důkazy popisuje
[validační zpráva](../reports/LIVE-VALIDATION-2026-09-22.md). Úspěšný lokální coding task,
Gmail a mechanické kontroly nejsou zárukou dokončení každé modelové úlohy.
Náročná obnova historického poškozeného vizualizéru zůstává neúspěšná; aplikace
ji nyní pravdivě označuje za nedokončenou. Plný návrh orchestrátora má nadále
[výslovně odložené části](../reports/ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md).

Nativní Ctrl+V obrázku a nové volání placeného generátoru nejsou touto revizí
prokázány; úspěšný test paste handleru není vydáván za jejich náhradu.
