# Co dál: pět věcí, co chybí

Psáno normálně, ne programátorsky. U každé věci je nejdřív, co uvidíš ty, a až pak
pár řádků, kde se to v kódu dělá — ty si může přečíst ten, kdo to bude psát.

---

## 1. Každý bot má svou složku

**Dnes:** všechno padá do jedné hromady. Zeptáš se Einsteina na rešerši o moru na
Sibiři a soubor přistane kdesi ve vaultu vedle všeho ostatního. Po dvaceti úkolech
nevíš, co je čí.

**Chceme:** každý bot má svůj adresář a ukládá do něj.

```text
Agents/
  Einstein/
    2026-10-05 Mor na Sibiři — rešerše.md
  Picaso/
    2026-10-05 Logo pro kavárnu.png
  Mia/
    2026-10-04 Oprava přihlašování — zápis.md
```

**Důležité rozhodnutí:** je to **podsložka pod jedním pracovním adresářem**, ne
oddělený prostor pro každého bota. Vypadá to podobně, ale chová se to úplně jinak:

- Podsložka: boti si pořád vidí pod ruce. Když Einstein předá práci Mie, Mia na ni
  dosáhne. Recenzent přečte, co má recenzovat.
- Oddělený prostor: Mia by na Einsteinovy soubory nedosáhla a aplikace by jí to
  rovnou zakázala. Předávání práce mezi boty by se muselo zakázat taky.

Oddělený prostor dává smysl jen tehdy, když chceš, aby **nějaký bot opravdu neměl
vidět** na část dat. To teď není ten případ.

> Kde: cesta se skládá v `lib/workspace.ts`; výchozí podsložku si bot ponese
> v nastavení (`BotProfile` v `lib/botTypes.ts`, které už dnes má volitelné pole
> `tools`). Hlídání hranice (`resolveInside`) i zámek na zápis zůstávají beze změny,
> protože kořen je pořád jeden.

---

## 2. Soubory se jmenují podle obsahu, ne podle prvních slov

**Dnes:** jméno souboru si vymýšlí model sám a nikde mu není řečeno jak. Výsledkem
je `mory-analyza-rusko-2026.md` — zkomolenina, která nejde přečíst ani najít.

**Chceme:** datum, pak krátký popis v jazyce, kterým jsi se ptal.

```text
2026-10-05 Mor na Sibiři — rešerše.md
```

Datum vepředu, aby šly soubory seřadit. Tři až osm slov. Žádné nalepené zkratky.

**Jak na to, aby to fungovalo vždycky:** jméno nesmí být jen prosba v promptu —
model ji půlku času nedodrží. Lepší je, aby **cestu i jméno skládala aplikace**:
bot řekne „tohle je report a jmenuje se takhle", aplikace dopíše datum, uklidí
nepovolené znaky a uloží to do složky toho bota. Stejný krátký dotaz na model, jakým
se dnes pojmenovávají chaty, se použije i tady.

> Kde: dnes to nikde není — v promptech botů ani v popisech nástrojů není o
> pojmenování a umístění výstupů jediná věta. Přibude pravidlo plus pomocná funkce
> vedle `lib/chatTitles.ts`.

---

## 3. Úkol se pojmenuje podle toho, co jsi chtěl

**Dnes:** na screenshotu je chat pojmenovaný `hele, hodne tedka slysim o epidemii …`
— prvních pár slov promptu.

**Tady je ale důležitá věc: ono to už umí.** V aplikaci je funkce, která po první
odpovědi požádá model o krátký, nejvýš šestislovný název, a hlídá i to, aby ti český
dotaz nepojmenoval anglicky. To, co vidíš, je **záložní varianta**, která nastoupí,
když se název nepovede získat.

Takže to není chybějící funkce, ale porucha. Nejdřív zjistit, proč vypadává:

- název se dělá až po první odpovědi — nedostal se chat do seznamu dřív a pak už se
  nepřepsal?
- vrátil model něco, co kontrola zahodila?
- je vůbec nastavený model, kterým se názvy dělají?

Oprava bude skoro jistě levnější než cokoliv jiného v tomhle seznamu.

> Kde: `summariseTitle` v `lib/llm.ts:44` a `conversationTitle` v `lib/chatTitles.ts`.

---

## 4. Spark umí vyrobit nového bota

**Chceme:** řekneš „vytvoř cestovního bota" a Spark tě tím provede.

Ptá se postupně, ne formulářem na jednu obrazovku:

1. K čemu bude? (jednou větou)
2. Jak má psát a chovat se?
3. Co smí — jen hledat a číst, nebo i psát soubory a spouštět příkazy?
4. S kým v týmu má spolupracovat?
5. Jaký model má používat? (nebo nech výchozí)

Na konci ukáže, co z toho vzniklo, a teprve po tvém odsouhlasení bota založí.

**Avatar:** když je internet, Spark nabídne vygenerovaný obrázek podle popisu. Tahle
část **už hotová je** — aplikace umí z textového popisu udělat čtvercovou ikonu a
zmenšit ji na 96 × 96. Jen k tomu dnes Spark nemá přístup; chybí mu to jako nástroj.

> Kde: `generateBotIcon` v `lib/botIconGeneration.ts` existuje a funguje. Nový
> nástroj pro zakládání bota by zapisoval do stejného úložiště jako obrazovka
> s nastavením botů. Pozor: zakládání bota je zápis, takže ho smí jen bot, se kterým
> mluvíš — delegovaní pomocníci mají povolené jen čtení (`lib/workerPolicy.ts`).

---

## 5. Upozornění, když chat běží ve starém adresáři

Tohle jsi nezadal, vyšlo to z rozboru, ale patří sem — je to past, která tiše kazí
ostatní čtyři body.

**Co se děje:** když změníš pracovní adresář, **staré konverzace zůstanou v tom
starém**. Nahoře v okně přitom svítí ten nový. Takže si myslíš, že bot pracuje v A,
a on celou dobu zapisuje do B.

**Chceme:** když se adresář konverzace liší od toho nastaveného, ať to chat řekne
jednou větou.

> Kde: nový běh bere adresář z předchozího běhu té konverzace
> (`app/api/chat/route.ts:53`), zatímco hlavička si tahá ten globální. Je to jen
> zobrazení — hodnota je na klientovi už dnes k dispozici.

---

## V jakém pořadí

1. **Pojmenování úkolů** (bod 3) — nejspíš jen oprava něčeho, co už existuje, a je
   vidět okamžitě.
2. **Složky a jména souborů** (body 1 a 2) — patří k sobě, dělat najednou. Tohle je
   ta věc, kvůli které to celé začalo.
3. **Upozornění na adresář** (bod 5) — pár řádků, ale ochrání body 1 a 2.
4. **Zakládání botů** (bod 4) — největší kus práce a jediný, který přidává něco
   úplně nového. Až budou předchozí tři hotové.

---

# Úklid

Tohle je druhá hromádka. S pěti body nahoře nesouvisí, ale leží to ve stejném
adresáři a jednou se to udělat musí. Vyšlo to z rozboru repa.

## 6. ESLint — hlídač, který tam chybí

**Dnes:** v projektu není žádná automatická kontrola kódu. Je tam kontrola typů, ta
najde, když někam pošleš číslo místo textu. Nenajde ale zapomenuté čekání na
výsledek, nepoužitou proměnnou nebo chybu v obsluze okna.

To první je u tohohle projektu podstatné: je plný operací, které něco dělají na
pozadí, a když se na jednu zapomene počkat, chová se to náhodně — jednou projde,
podruhé ne.

**Jak to nasadit, aby to nebolelo:** první spuštění vysype stovky nálezů. Kdyby se
to rovnou zapojilo do kontroly na GitLabu, zčervená to a zůstane to červené.
Takže: zapnout úzkou sadu pravidel, srovnat je, a teprve pak přidat do CI.

Čím víc toho boti budou psát sami — a body 1 až 4 jdou přesně tím směrem — tím víc
se tahle věc vyplatí.

## 7. 8,5 GB starých buildů

V adresáři leží jedenáct kopií sestaveného programu:

```text
.next                        1 654 MB
.next-preview                  820 MB
7× .next-preview-backup-…    4 833 MB   ← tyhle jsou k ničemu
.next-check                    709 MB
.next-release                  488 MB
```

Těch sedm záloh s náhodnou příponou je odpad, dohromady 4,8 GB. Smazat je bezpečné.

**Ale:** v projektu není nic, co by je vyrábělo — prohledal jsem to. Dělá je něco
mimo, nejspíš nástroj, který spouští náhledy. Takže je smažeš a za týden jsou zpátky.
Má smysl zjistit, co je dělá, dřív než se mažou.

Zbylé čtyři složky (`.next`, `.next-preview`, `.next-check`, `.next-release`) jsou
každá k něčemu, ty nechat.

## 8. Dvě drobnosti, které se pletou

**V nastavení typů jsou odkazy na tři složky, které neexistují.** Nevadí to, prázdný
odkaz nic nestojí — rozbor tvrdil opak, ale to je omyl. Co stojí za pozornost je
naopak to, že čtyři *existující* složky s buildy tam jsou všechny, takže se při
kontrole čtou čtyři kopie téhož. Pět minut práce, kosmetika.

**Soubor s nastavením botů má 126 kB, ale 113 z nich jsou obrázky.** Pět avatarů
zapsaných přímo do souboru jako text. Vlastní popisy botů zabírají 13 kB. Rozbor
radil rozdělit ty popisy — to by uklidilo těch 13 kB a zbytek nechalo být. Jediné,
co tam dává smysl, je vytáhnout avatary ven jako obrázkové soubory.

## 9. Testy

Je jich 121 a pouští se **jeden po druhém**, ne naráz. Není to opomenutí, je to
rozhodnutí kvůli sdílené databázi. Než by se daly pouštět souběžně, musela by se
vyřešit její izolace.

Co by se hodilo dřív: možnost pustit jen část, ne vždycky všechno. Při ladění jedné
věci se nečeká na zbylých sto dvacet.

## Co tenhle plán neřeší

Padlou kontrolu na GitLabu z 1. října. Ta oprava už je hotová a nahraná — test se
přestal zajímat o to, kde PowerShell zalomí řádek. Jestli přijde další mail, padá to
na něčem jiném a bude to vidět v záznamu toho běhu.
