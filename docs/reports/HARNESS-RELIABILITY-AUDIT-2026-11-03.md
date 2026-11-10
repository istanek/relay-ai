# Relay AI: audit spolehlivosti harnessu

Datum: 3. listopadu 2026. Výchozí commit `e2f71bb`, audit včetně lokálních oprav
incidentu `mvzukv63s1dyiv`. Tento dokument odlišuje opravené vady, skutečně
reprodukované další vady a rizika zjištěná čtením kódu. Není prohlášením, že Relay
už prošel několikahodinovým zátěžovým testem.

Navazující implementace, skutečné testy i další nalezené vady jsou zaznamenané v
[konsolidaci harnessu](HARNESS-CONSOLIDATION-2026-11-03.md). Nálezy níže popisují
výchozí stav auditu; průběžné výsledky se nezapisují zpětně jako původní úspěchy.

## Závěr

**Ano, v řídicí logice se nahromadily překrývající se mechanismy.** Nejde hlavně
o počet agentů nebo vzhled aplikace. Několik částí systému nezávisle rozhoduje,
zda nastal pokrok, kdo má co ověřit, zda lze uvolnit workspace a kdy je hotovo.
Každá má rozumný místní účel, ale jejich kombinace vytváří rozpory.

Naším cílem má být jeden spolehlivý průběh úkolu, který může pokračovat hodiny.
Samotné zvýšení počtu požadavků to nezajistí. Potřebujeme stabilního vlastníka
úkolu, trvalý přehled o hotové práci, stejná pravidla pro pracovníky a řídicího
agenta, obnovu konkrétního selhání a pravdivý stav v UI.

Doporučuji postupnou konsolidaci existujícího jádra. Kompletní přepis by zahodil
dobře fungující transakce, evidenci výsledků a ochrany proti opakování externích
akcí. Přidání dalšího modelového „supervizora“ by rozpory ve stavu nevyřešilo.

## Co se v posledním běhu skutečně stalo

Zdroj: uživatelem exportovaný `run2.json`, root `mvzukv63s1dyiv`.

1. Spark několikrát opravoval argumenty acceptance kontraktu, ještě než začala
   implementace. Rozhraní nástrojů a pravidla role nejsou dostatečně sladěná.
2. Einstein dokončil první konzultaci `mvzultxuk11nbt`.
3. Mia dokončila implementaci `mvzumu7mie34u4`. Parent následně zaznamenal
   **7/7 splněných kontrol**. To dokládá tyto konkrétní kontroly, nikoli automaticky
   splnění všech požadavků na interakce.
4. Spark skutečně provedl zvýšení/snížení množství, odstranění položky a filtr.
   Po dalších zkráceních kontextu se choval, jako by část práce ještě neudělal,
   a jeho závěrečný přehled některé provedené interakce popřel.
5. Einstein dostal druhé, odlišné zadání `mvzupnjoa2b77y`. Automatické dokončení
   po konzultantovi pouze pro čtení vyžadovalo `verify_task`, které jeho role
   nesmí spouštět. Panel zobrazil oba běhy jako dva boty.
6. Prohlížeč nabízel tlačítko množství uvnitř zavřeného vysunutého panelu.
   Nešlo o rozbité tlačítko: po otevření košíku fungovalo. Chybná diagnóza
   doporučovala scroll; cílený scroll hlásil úspěch, i když panel nemohl odkrýt.
7. Dva běžné scrolly pak posunuly stránku z 0 na 800 a 1600 pixelů. Třetí
   identický požadavek harness odmítl ještě před provedením jako „bez pokroku“.

To je selhání souhry komponent. Jedna unit test sada pro košík nebo panel Team
nemůže potvrdit správnost celého tohoto řetězce.

## Opravy této konkrétní chyby

| Oblast | Změna | Praktická hranice |
| --- | --- | --- |
| Team | Jedna karta podle stabilního ID bota, uvnitř jednotlivá zadání s původními stavy, chybami a odkazy | Nevymazává ani nepřepisuje neúspěšné zadání |
| Prohlížeč | Nezobrazuje ovládání úplně odsunutého pevného panelu; nemožný scroll vrací pokyn panel otevřít | Běžné prvky pod přehybem a posuvné panely zůstávají ovladatelné; žádné force-click |
| Opakování scrollu | Rozhoduje zaznamenaná poloha a obsah, ne samotná shoda argumentů | Opakování bez změny se stále zastaví |
| Dokončení konzultace | Read-only role nepřebírá povinnost spustit kontroly parentových výstupů | Spark i coding worker dál musí splnit své kontroly |
| Kontext | Při tlaku na kontext zůstává stručný index odlišných interakcí a vrácených konzultací s odkazy na přesný záznam | Index akcí není důkaz úspěchu celého požadavku; velmi malý kontext stále vyžaduje recall |
| Rozpočet konzultace | Odstraněny pevné interní limity osmi kol a 300 sekund; používá se nastavení běhu a sdílené účtování | Zůstávají nejvýše tři konzultace v jedné dávce; přijetí další dávky kontroluje hranici šesti delegovaných běhů v pokusu, do níž započítává i coding workery |
| Příjemce konzultace | Veřejný nástroj vyžaduje explicitní `bot_id` z nabídnutého týmu; vynechání už tiše nevytvoří pracovníka pod Sparkem | Neřeší případ, kdy model výslovně zvolí jiného povoleného bota; skutečný účastník se ověřuje zvlášť |

Tabulka popisuje implementované lokální změny, nikoli dokončenou přestavbu
harnessu. Nálezy v následující části zůstávají otevřené a etapy A–F níže jsou
návrh další práce. Rozsah skutečně provedených testů se uvádí zvlášť; nativní
přehrání uloženého běhu ověřuje UI, nikoli úspěch nového modelového úkolu.

Podrobné ověření náhledu a jeho omezení jsou v
[záznamu opravy](TEAM-REPAIR-VALIDATION-2026-11-03.md).

## Nejpodstatnější zbývající problémy

P1 znamená reálné riziko nesprávného zastavení, blokace, výsledku nebo akce po
Stop. P2 znamená důležitou nesrovnalost, škálování nebo provozní omezení.

### 1. Dvě nezávislé definice pokroku — P1

`lib/runLoopDispatch.ts:53` porovnává argumenty před akcí. `lib/runProgress.ts`
hodnotí novost výsledků po akci. Výjimka pro scroll opravuje incident, ale třeba
tři správné stejné kliky mohou stále zasáhnout první ochranu. Druhá ochrana
může naopak považovat nové transportní ID za nový obsah.

**Sjednotit:** nástroj vrací strukturovaný výsledek a změnu skutečného stavu.
Jedna politika pokroku rozhoduje o další práci podle verze souboru, hodnoty
ovládacího prvku, posunu v obsahu nebo dokončení čekající operace. Ochrana proti
opakování nejisté platby, odeslání či generování zůstává samostatně před akcí;
to je jiný problém než stagnace. Nepřidávat další seznam výjimek po nástrojích.

### 2. Zámek workspace směšuje několik různých odpovědností — P1

`lib/toolOperations.ts:98,169,234` spojuje vlastnictví celého pracovního adresáře,
živý zapisující proces a nejistý vzdálený výsledek. Zámek často zůstává po celý
běh, tedy i při dlouhém přemýšlení nebo review. Nový soubor vedle starého sám
o sobě problém neřeší. Běžící preview proces může navíc zabránit předání opravy
Mie, protože parent nemůže odevzdat vlastnictví (`lib/codingOrchestration.ts:60`).

**Skutečně reprodukovaná další vada:** neplatné JSON argumenty MCP selžou před
jakýmkoli spojením, přesto je wrapper označí za `outcome_unknown` a zablokuje
další chat. Původní akce se vůbec neodeslala.

**Oddělit:** vlastnictví úkolu, dočasné oprávnění zapisovat, životnost procesu a
zákaz opakovat konkrétní externí operaci. Preferovat samostatný pracovní prostor
úkolu a explicitní předání výsledku. Neodemykat skutečně běžící proces pouhým
vypršením časovače. Rozlišit `not_dispatched`, `running`, `settled` a vzdálené
`unknown` na základě typu výsledku, nikoli textu výjimky.

### 3. Stop není jednotně hlídán na všech hranicích zápisu — P1

Trvalý záznam zrušení v `lib/runLifecycle.ts` je správný základ. Některé adaptéry
ale nekontrolují zrušení těsně před uložením výstupu.

**Skutečně reprodukovaná další vada:** `lib/mcpImages.ts:69-80` zapíše PNG i při
signálu, který už byl zrušen. Test použil produkční funkci a dočasný adresář,
bez modelu a bez externí služby. Dále podle kódu úplný Stop prohlížeče nezachová
stejnou informaci o již odeslaných požadavcích jako přerušení kroku; externí
transakce nebyla v tomto auditu prováděna.

**Sjednotit:** kontrola identity pokusu a zrušení před každým lokálním commitem;
zdroje procesu/prohlížeče ruší společný správce. UI okamžitě potvrdí Stop.
Úklid zdrojů a nejistý vzdálený výsledek mají vlastní evidenci. Stop nelze
zaměňovat za vrácení již odeslané externí akce.

### 4. Dokončení a schopnosti role mají více zdrojů pravdy — P1/P2

Povolené nástroje, viditelné artefakty, rodičovské review a finální kontrola se
odvozují zvlášť (`workerPolicy`, `codingOrchestration`, `runLoopCompletion`,
`verification`). Einsteinova vynucená zakázaná kontrola byla přímý důsledek.

**Sjednotit:** uložená role `owner / implementation / consultation` současně
určuje schopnosti a závazky dokončení. Konzultant dokončuje dodání nálezu,
nikoli celý web. Explicitní a automatická verifikace mají jednu implementaci
provedení a záznamu výsledku. Parent rozhoduje o splnění celého zadání.

### 5. Stav hotové práce je stále příliš závislý na shrnutí kontextu — P1/P2

`lib/context.ts:651-663` vkládá index důkazů do volitelného rozpočtu paměti.
Při nedostatku místa může chybět. `runEvidenceContext.ts` a
`codingWorkerEvidence.ts:41` uchovávají odlišně zkrácené pohledy na stejné
výsledky. Záznam `update_plan` je modelový plán, nikoli autoritativní seznam
splněných kontrol. Původní běh měl několik opravdových interakcí, které pozdější
odpověď považovala za neprovedené.

**Sjednotit:** trvalý přehled požadavků, artefaktů a důkazů s jejich verzemi.
Kontext je jen omezený výběr z této evidence; shrnutí jej nesmí přepisovat.
Povinné minimum před každým pokračováním: aktuální zadání, hotové výstupy,
nevyřešené kontroly, poslední závada a navazující krok. Výsledky pracovníka musí
mít vlastní autorství a oddělenou platnost; nelze je automaticky vydávat za
osobní test Sparka.

### 6. Kontroly neumějí jednotně popsat stavovou interakci — P2

`lib/tools.ts:136-150` nabízí browser acceptance jen nad novou stránkou s prázdným
úložištěm. Košík, theme a persistence se testují jinou cestou přes interaktivní
browser. Výsledkem je rozdíl mezi „7/7 checks“ a úplností požadované interakce.
Požadavky na kontrakt se navíc liší podle role; model v incidentu opakovaně
zkoušel argumenty, které runtime odmítl.

**Zjednodušit:** oddělit cíl uživatele od technického testovacího plánu a vytvořit
znovuspustitelné interakční scénáře: setup → akce → pozorování → assertion,
včetně stejné browser session a předpokládaných dat před reloadem. Schéma
nástroje musí odpovídat povolené roli. Neměnit UI produktu jen proto, aby prošel
nevhodně navržený test. Změna chybně sestaveného testu musí být viditelná a
zachovat původní požadavek; nesmí tajně snížit laťku.

### 7. Dlouhý běh používá rozpočty s nekompatibilní životností — P1/P2

Sdílené požadavky jsou trvalé, ale některé recovery počty platí pro celý pokus:
jedna obnova streamu, dvě obnovy uříznutého výstupu, čtyři obnovy kontextu.
Po hodině úspěšné práce může nesouvisející nová chyba narazit na starý spotřebovaný
limit. Po ručním Continue se naopak část ochranného stavu resetuje.

**Sjednotit:** recovery epizoda patří konkrétní chybě a verzi vstupů. Nový
prokazatelný pokrok epizodu uzavře; opakování stejné chyby ji neobnoví. Uživatelův
celkový finanční/časový limit je jiná osa. Zachovat jeden atomický měřič
požadavků a rozdělení rezervy pro parentovo dokončení. Pevný limit osmi kol
konzultace je touto opravou odstraněn, další skryté odlišnosti zbývají.

Při neomezené délce chybí aplikací vlastněná politika pro stream, který posílá
heartbeat bez užitečného výstupu (`sse.ts`, `runHealth.ts`). To je riziko podle
kódu, nikoli prokázaná příčina někdejšího zamrznutí. Řešit v transportu jednoho
modelového tahu; ne dalším agentem, který bude hádat, zda úkol žije.

### 8. UI a routování znovu interpretují vlastnictví a stav — P1/P2

`teamActivitySnapshot.ts:49-61` omezuje seznam na prvních 64 běhů a ze stejného
zkráceného seznamu odvozuje celkovou aktivitu. Pozdější živý worker může chybět.
Další části UI přitom odvozují „review“ jiným způsobem (`codingActivity.ts`,
`codingTranscript.ts`). Follow-up znovu prochází globálním routerem; prázdný
chat s vybraným coding týmem není totéž jako už běžící svázaný task.

**Sjednotit:** stav aktuálního pokusu počítat nad celou jeho rodinou běhů,
seznam karet stránkovat odděleně. Celkový pohled na úkol může navíc zahrnout
starší pokusy, ale nesmí zaměnit jejich výsledek za stav aktuálního pokusu.
Jeden serverový pohled vrací stav, fázi, aktivní účastníky a přesně
to, kdo má udělat další krok. Běžné pokračování svázaného úkolu jde přímo jeho
koordinátorovi; globální router vybírá tým pro nové zadání nebo explicitní změnu.
Teprve nad tím stavět navržený skupinový chat.

**Další ověřená nesrovnalost předání výsledku — P2:** finální modelový odkaz
„clickable preview“ na HTML v aktuálním UI otevře zdroj v Code review. Následné
„Open website“ je samostatná akce. Skutečný UI test ověřil správný soubor i jeho
hash; nešlo o chybějící výstup. Přesto musí typ předaného výstupu a popis akce
odpovídat tomu, co uživatel po kliknutí dostane. Náhled, úprava zdroje a stažení
mají být explicitní možnosti artefaktu, ne význam odhadovaný z textu modelu.

## Doporučené jednodušší uspořádání

```mermaid
flowchart TD
    U[Nové zadání nebo pokračování] --> C[Task controller: jediný vlastník průběhu]
    C <--> L[(Trvalý stav úkolu a důkazů)]
    C --> D{Další platný krok}
    D --> W[Model / pracovník / nástroj]
    W --> R[Strukturovaný výsledek a správa zdrojů]
    R --> L
    L --> P[Jedna politika pokroku a obnovy]
    P --> C
    C --> V[Ověření konkrétních povinností]
    V --> L
    L --> UI[Chat, Team, stav a odkazy na výstupy]
    S[Stop] --> L
    S --> R
```

Spark je uživatelský koordinátor; autoritou nad životním cyklem je deterministický
controller v aplikaci. Mia implementuje, Einstein dodává review, Jev může
doporučovat směrování nebo posouzení omezené otázky. Žádný další model nesmí
tajně převzít odpovědnost za stav tasku.

Modelový loop může pokračovat bez pevného počtu kroků, pokud to uživatel nastavil.
Každý průchod zpracuje výsledek, aktualizuje trvalý stav a zvolí další práci.
Dokončení znamená doložené povinnosti a předané výstupy. Skutečný vnější blokátor
se uvede konkrétně; nelze slíbit, že každé zadání jde automaticky dokončit.
Čekající externí operace není automaticky stagnace, stejně jako nový token není
automaticky pokrok úkolu.

### Invarianty, podle kterých posoudit konsolidaci

1. **Jedno autoritativní rozhodnutí:** přechod stavu provádí controller v transakci.
   UI, Jev, text odpovědi ani dokončení jednoho workera samy neukončují celý úkol.
2. **Závěr patří verzi výstupu:** kontrola odkazuje na konkrétní artefakt/verzi,
   session a původ důkazu. Následná změna zneplatní dotčené kontroly; zkrácení
   kontextu je nesmí ztratit ani povýšit na nové ověření.
3. **Stop má přednost:** starší pokus nesmí po zrušení uložit nový výstup nebo
   později přepsat stav na úspěch. Již odeslané vzdálené akci zůstává její receipt;
   UI nemá čekat na vyřešení jejího světa, aby potvrdilo přijetí Stop.
4. **Blokace má vlastníka a rozsah:** každý držený zdroj musí mít identitu,
   důvod a cestu k uvolnění. Nejistý výsledek jedné vzdálené operace neznamená
   vlastnictví všech lokálních souborů na neurčito.
5. **Opakování není automaticky chyba:** další stejná akce může být správná;
   předchozí neznámý externí efekt naopak neopakujeme jen proto, že začal nový
   pokus. Recovery reaguje na konkrétní chybu, ne na obecné přání „zkus znovu“.
6. **Dodání je samostatná povinnost:** web/PDF/obrázek existuje, lze jej otevřít
   přes skutečné UI a závěr říká, co se opravdu ověřilo. Záznam `completed` ani
   počet zelených technických kontrol nenahrazuje splnění uživatelova zadání.

### Jak má controller rozhodovat po výsledku

| Zaznamenaná skutečnost | Další krok |
| --- | --- |
| Ověřený pokrok, zbývá práce | Pokračovat v aktuálním úkolu se stejným vlastníkem |
| Opravitelná konkrétní vada výstupu | Předat přesný nález a verzi výstupu implementaci, pak zopakovat dotčené kontroly |
| Přechodná chyba před odesláním | Obnovit krok podle typu chyby a rozpočtu příslušné recovery epizody |
| Vzdálená akce odeslána, výsledek neznámý | Zjišťovat výsledek pomocí receipt/operation ID; neopakovat efekt naslepo |
| Opravdu chybí přístup nebo rozhodnutí uživatele | Uvést konkrétní blokátor a zachovat navazující krok; netvrdit dokončení |
| Všechny povinnosti doložené a výstup předaný | Dokončit úkol a uvolnit vlastněné zdroje |
| Stop | Zrušit generaci pokusu a lokální akce; odděleně evidovat úklid a vzdálené nejistoty |

Tato pravidla jsou cílový kontrakt, nikoli tvrzení, že už jsou implementovaná.
Nejde o pevný lineární scénář: implementace a review mohou opakovaně přecházet
mezi sebou. Opakovat se má práce potřebná k odstranění doložené vady, ne celý
pipeline včetně již hotového výzkumu a nezměněných kontrol.

## Co zachovat, sloučit a odstranit

**Zachovat:** transakční přijetí úkolu, jedinečný aktivní běh konverzace, trvalý
Stop a přednost zrušení před pozdním úspěchem, hash/CAS ochranu souborů, přesné
záznamy nástrojů, skutečné browser hit testing, identitu procesů a evidenci
nejistých externích efektů. To jsou užitečné invarianty.

**Sloučit:** definici role a jejích povinností; vykonání verifikace; rozhodování
o pokroku a recovery; přidělování rozpočtu; projekci stavu pro všechny části UI;
zápis a rušení výsledků všech nástrojů.

**Postupně odstranit po migraci:** obecné ukončování podle shodných argumentů,
odhad výsledku podle textu chyby, automatické přeroutování pokračování existujícího
úkolu, skryté limity podle typu workera a držení lokálního workspace pouze kvůli
nejistotě vzdálené operace. Nemazat historické nejistoty bez posouzení jejich
skutečného efektu.

## Pořadí práce a podmínky přijetí

| Etapa | Konkrétní výstup | Povinné skutečné ověření |
| --- | --- | --- |
| A: smlouva výsledků nástrojů | Typed preflight/dispatch/settlement/cancel, společná hranice commitu | Neplatné MCP argumenty nezamknou další chat; Stop před uložením nic nezapíše; odeslaná akce neztratí receipt |
| B: controller a role | Jedno rozhodování o pokračování/dokončení, explicitní povinnosti jednotlivých rolí | Konzultace před i po implementaci; parent stále odmítne vadný výstup; opravný cyklus se sám vrátí do práce |
| C: pokrok, recovery a kontext | Jeden měřič skutečných změn; trvalá evidence kontrol; epizody obnovy | Tři stejné správné kliky pokračují; skutečný no-op se řeší; po opakovaných kompakcích se nezapomene quantity/remove |
| D: zdroje a souběh | Samostatná životnost procesů, zápisů a remote evidence | Preview → nález chyby → Mia opraví → nové ověření; dva nezávislé tasky; Stop/nový task bez cizího zápisu |
| E: task view a pokračování | Jeden stav pro všechny obrazovky, stabilní owner a explicitní queue | >64 zadání včetně živého nejstaršího/nejnovějšího; reload, zavřené UI, Continue, nový pokus |
| F: vytrvalostní test | Reálný několikahodinový task s přerušením a obnovením | Viz scénář níže; teprve poté tvrdit připravenost na dlouhé úlohy |

V každé etapě migrovat existující volající a odstranit nahrazenou větev. Neponechat
nový mechanismus vedle starého jako další vrstvu. Group chat, další modelové
rozhodování a nové funkce paměti nyní nejsou první priorita.

## Co musí obsahovat několikahodinový test

- Reálný poskytovatel a více implementačních/review cyklů, které mění skutečné
  soubory a pracují v reálném prohlížeči. Dlouhé umělé čekání samo nic nedokazuje.
- Opakované kompakce a kontrola, že zůstává pravdivý seznam požadavků, výsledků,
  testů a nejistot. Dvě oddělená transportní selhání s úspěšnou prací mezi nimi.
- Restart rendereru i procesu; explicitní Continue zachová požadavek a nebude
  automaticky opakovat již odeslaný externí efekt.
- Stop při modelu, zápisu, review, předání a ukládání výsledku. Měřit zvlášť
  potvrzení Stop, zastavení lokálních akcí a dokončení úklidu zdrojů.
- Stejný stav v chatu, Team, sidebaru a receipt; artefakt existuje, odkaz funguje,
  web/PDF lze skutečně otevřít. Nestačí „completed“ v databázi.
- Měřit počet falešných zastavení, opakovaných kontrol, obnov, požadavků,
  spotřebu paměti, odezvu UI a zbylé procesy. Neodvozovat úspěch pouze z tokenů.
- Nativní běh Windows x64, Windows ARM64 a macOS ARM64. Tento audit a aktuální
  nativní ověření byly provedeny na Windows x64; ostatní platformy nejsou ověřené.
  POSIX větev navíc podle kódu nemá stejný důkaz ukončení procesu jako Windows;
  nejde tedy jen o chybějící výsledek testu (viz audit životnosti nástrojů).

## Podklady a rozsah auditu

Audit vznikl nezávislým průchodem tří oblastí a následným sjednocením závěrů:

- [Provádění, rozpočty, dokončení a recovery](audits/2026-11-03-execution.md).
- [Nástroje, Stop, workspace a životnost procesů](audits/2026-11-03-tools-lifecycle.md).
- [Vlastnictví úkolů, routování a UI projekce](audits/2026-11-03-task-views.md).

Kořenový průchod navíc kontroloval kompakci, předávání důkazů z workerů,
schéma acceptance kontraktu a integraci aktuálního testu. Nálezy uvádějí konkrétní
zdroje a rozlišují reálné reprodukce od dosažitelných rizik podle kódu. Nejde
o formální verifikaci každého řádku repozitáře ani audit zabezpečení poskytovatelů.

**Rozhodnutí:** opravu konkrétního incidentu lze posoudit podle přiložených důkazů.
Tvrzení, že harness už spolehlivě řeší libovolné několikahodinové úkoly, zatím
podložené není. Další práce má zmenšit počet nezávislých řídicích pravidel a
otestovat jejich společný životní cyklus, ne jen dál přidávat opravné výjimky.
