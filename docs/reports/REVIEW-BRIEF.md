# Zadání nezávislé revize architektury

Předmět: RTX SPARK AI, stav zdrojů z 2026-09-21.
Nejdříve číst [současnou architekturu](ARCHITECTURE-REVIEW.md), potom
[návrh orchestrátora](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md) a
[výsledky živého ověření](LIVE-VALIDATION-2026-09-21.md).

## Správný podklad

Revize se týká pracovního stromu `fix/handoff-continuation` založeného na
`319e182`, včetně neucommitovaných změn a nových souborů. Manifest zůstává
`1.0.3`. Samotný publikovaný tag nebo checkout čistého main neobsahuje všechny
popsané opravy. Před revizí zaznamenat HEAD, branch, status a dostupnost nových
modulů `handoffContext`, `handoffContinuation`, `historicalArguments` a
`googleWorkspaceErrors`.

Uživatel požaduje skutečné runtime ověření změn. Mock a unit testy jsou užitečné,
ale jejich průchod se nesmí vydávat za úspěch modelového úkolu. Dlouhý Qwen test
v této sadě skutečně selhal; nezamlčovat jej vedle 391 úspěšných regresních testů.

Instalátor, release a publikování jsou výslovně odložené. Review samo neopravňuje
měnit aplikaci, oprávnění, osobní profil nebo spouštět placené/externí akce.
Produkční databáze, credential vault a soukromé exporty nejsou součástí
portable review podkladů. Citlivé testovací soubory z `tests/.tmp` neposílat
jinému poskytovateli; lze použít sanitizovaný souhrn výsledků v dokumentaci.

## Doporučené nezávislé pohledy

| Reviewer | Zaměření |
| --- | --- |
| A — řízení úkolů | Životní cyklus, handoff versus delegace, návrat výsledku, resume, smyčky, budgets, kontrakty, dokončení a výjimky. |
| B — data a oprávnění | Google provenance, role Sparka, přenos lokální/cloud, memory/Obsidian, shell/MCP, loopback HTTP a credentials. |
| C — souběh a provoz | Sdílený workspace, scheduler a ruční chaty, transakce, pády, idempotence, Stop, změny modelu a desktop procesy. |
| D — produkt a ověřitelnost | Psaní Sparkovi i specialistovi, srozumitelné stavy, skutečné testy, velikost první etapy a priority. |

Revieweři by měli nejdříve formulovat vlastní zjištění a teprve potom porovnat
výsledky. Shoda více modelů není sama o sobě důkaz správnosti.

## Formát každého zjištění

Uvést závažnost, dotčenou vrstvu a status: **prokázaný problém současného kódu**,
**mezera návrhu**, **neověřená hypotéza** nebo **volitelné zlepšení**.
Dále popsat konkrétní spouštěč a dopad, odkaz na soubor/funkci a případně řádky,
důkaz nebo chybějící důkaz, nejmenší vhodnou změnu a způsob jejího skutečného
ověření. U změny politiky uvést dopad na uživatelská oprávnění a kompatibilitu.

Priority: P0 — bezprostřední závažná ztráta dat nebo překročení oprávnění;
P1 — běžný uživatelský úkol selže, výsledek se ztratí nebo je mylně dokončen;
P2 — méně běžná chyba, nejasná hranice či významná provozní slabina;
P3 — zlepšení bez aktuálně prokázaného selhání. Prioritu zdůvodnit; automaticky
neklasifikovat každé chybějící enterprise opatření jako chybu osobní desktop aplikace.

## Otázky, na které má review odpovědět

1. Je rozdělení serverový koordinátor / model Spark / specialista / ověřovatel
   správné? Co opravdu vyžaduje další modelový průchod?
2. Jak garantovat stejné řízení úkolu zadaného Mie i Sparkovi bez duplicitních
   konverzací a skrytého odesílání historie cloudovému koordinátorovi?
3. Jaký nejmenší persistentní model práce umožní návrat zapisujícího specialisty,
   Continue po handoffu a zotavení po pádu?
4. Kde musí být verzovaný kontrakt a kontrola aktuálnosti artefaktů, aby nešlo
   uzavřít úkol starým testem nebo oslabenými kritérii?
5. Jak rozlišit skutečné zaseknutí od legitimního čtení velkých souborů? Jaká
   omezená oprava řeší zaznamenaný Qwen problém bez neomezeného retry?
6. Jak zabránit konfliktům mezi dvěma chaty a schedule? Stačí první etapa
   s jedním zapisujícím vykonavatelem a jaká je přesná hranice jeho zámku?
7. Které dnešní bezpečnostní kontroly jsou v kódu a které pouze v promptu?
   Co se změní při MCP, shellu, pomocném modelu, paměti a exportu?
8. Které plánované „garance“ nelze slíbit pro libovolný model a externí službu?
   Které mají být označené jako heuristika, omezení nebo neznámý stav?
9. Jaké živé scénáře na x64 a ARM64 mají blokovat vydání a které stačí pokrýt
   regresně? Co stále chybí v nynější sadě důkazů?
10. Jaká je doporučená první implementační etapa, její invarianty a podmínky
    dokončení? Co lze odložit, aniž by zůstal současný problém „task umřel“?

## Krátké zadání pro vložení jinému agentovi

> Proveď nezávislou revizi aktuálního pracovního stromu RTX SPARK AI a dokumentů
> ARCHITECTURE-REVIEW.md, SPARK-ORCHESTRATOR-PROPOSAL.md a LIVE-VALIDATION-2026-09-21.md.
> Ověř tvrzení proti zdrojům; rozliš současné chování, návrh a neověřené předpoklady.
> Soustřeď se na ztracené předání práce, falešné dokončení, resume/kompakci,
> souběh zápisů, oprávnění a lokální versus cloudové modely. Vrať prioritizované
> konkrétní připomínky s odkazy do kódu, dopadem a testem. Zachovej známý neúspěch
> skutečného Qwen stress testu. Neprováděj změny, instalátor, release, placené
> požadavky ani práci s osobními credentials; toto je nejprve review návrhu.
