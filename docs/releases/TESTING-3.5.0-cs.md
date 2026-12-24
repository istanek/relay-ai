# Co otestovat na Relay AI 3.5.0 (česky)

Krátký český seznam pro ruční zkoušku 3.5.0. Podrobnější anglická verze je v [TESTING-3.5.0.md](TESTING-3.5.0.md).
Napište, co jste viděli, i když to sedí.

Instalátory jsou u vydání [v3.5.0 na GitHubu](https://github.com/istanek/relay-ai/releases/tag/v3.5.0) a na GitLabu.
Na začátek: Nastavení → O aplikaci (**About**) ukazuje **3.5.0** a chaty, boti a pracovní složka zůstaly.

## 1. Práce bota na jednom řádku

1. Zapněte **Approvals: auto** a zadejte něco o více krocích, třeba: „Spusť postupně pět krátkých příkazů: datum, název
   počítače, volné místo na disku, běžící programy a název sítě. Po každých dvou mi napiš, co jsi zjistil.“
2. **Čekáte:** jeden řádek, například **Running a command** nebo **Thinking**, a počet kroků. Příkazy obrazovku neplní.
3. Klikněte na řádek. **Čekáte:** rozbalí se kroky i přemýšlení bota, v pořadí, jak šly za sebou.

## 2. Stahování modelů

Settings → **Local models** → **Get models**. Nejlepší zkouška je model o 10 GB a víc, ten se ještě nezkoušel.

1. Otevřete **Review download**. **Čekáte:** nahoře je zřetelné tlačítko **← Get models**, které vede zpět.
2. Spusťte stahování a dejte **Pause**. **Čekáte:** řádek „… is not finished“, kolik je uloženo, a tlačítka **Continue**
   a **Remove**.
3. Dejte **Continue**. **Čekáte:** stahování pokračuje od uložené velikosti, ne od nuly.
4. Na půl minuty vypněte síť. **Čekáte:** „The connection was lost. Trying again…“ a po zapnutí to samo pokračuje.
5. Zavřete Relay během stahování a znovu ho spusťte. **Čekáte:** stahování čeká na **Continue**, samo se nerozběhne.
6. **Čekáte:** stahování delší než hodina už nic neukončí a hotový model je v **Installed** a funguje.

Stahování přerušené ve verzi 3.4.0 pokračovat nejde, musí začít znovu.

## 3. Výsledek, který nikdo nezkontroloval

1. Napište: „Zapiš tři nápady na víkendový výlet do souboru trip.txt.“
2. Rozbalte řádek s kroky pod odpovědí. **Čekáte:** krok **Result not verified** se jménem souboru.

## 4. Přesná slova ze zadání

1. Napište botovi, který programuje: „Vytvoř `greet.py` přesně s touto funkcí: `async def greet(name: str) -> str`.
   Vrátí Hello a jméno. Nejdřív si zapiš požadavky a výsledek ověř.“
2. **Čekáte:** funkce v souboru má na začátku `async`.

## 5. Odmítnuté hledání na webu

1. Settings → **Search** → **DuckDuckGo · no key**, uložte a nechte bota něco vyhledat.
2. **Čekáte:** buď výsledky, nebo jasnou zprávu, že hledání bylo odmítnuto. Nesmí tvrdit, že web nic nenašel.
3. Vraťte zpět svého poskytovatele hledání.
