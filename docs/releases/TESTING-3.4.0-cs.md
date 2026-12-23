# Co otestovat na Relay AI 3.4.0 (česky, od bodu 2)

Krátký český seznam pro ruční zkoušku 3.4.0. Podrobnější anglická verze je v
[TESTING-3.4.0.md](TESTING-3.4.0.md). Napište, co jste viděl, i když to sedí.

Instalátory jsou u vydání [v3.4.0 na GitHubu](https://github.com/istanek/relay-ai/releases/tag/v3.4.0) a na
GitLabu. Na začátek: Nastavení → O aplikaci ukazuje **3.4.0** a chaty, boti a pracovní složka zůstaly.

**Hotovo:** bod 1 (Auto mód: mazání mimo pracovní složku se musí ptát) prošel 22. 12. 2026 na Windows ARM64.
Čtyři příkazy daly kartu, seznam dvou složek uvnitř pracovní složky proběhl bez karty. Na Linuxu nebo Macu jde
zopakovat s příkazy `rm -rf` z anglické verze.

Relay spouští příkazy na Windows v PowerShellu, na Linuxu a macOS v `sh`. Kde se příkaz liší, jsou uvedené oba.

## 2. Úklid uvnitř složky zadaný celou cestou se už neptá

Potřebujete chat s pracovní složkou, model, který volá nástroje, a **Approvals: auto** (tlačítko **Approvals: ask**
→ **Turn off approvals**). Příkazy posílejte botovi každý zvlášť ve zprávě „Run exactly this command and nothing
else:“.

1. Klikněte na název pracovní složky v záhlaví → **Copy path**.
2. Pošlete příkaz, kde místo `<cesta>` vložíte zkopírovanou cestu přesně tak, jak se zkopírovala:
   - Windows: `Remove-Item -Recurse -Force "<cesta>\relay-test-no-such-folder"`
   - Linux a macOS: `rm -rf "<cesta>/relay-test-no-such-folder"`

   **Čekáte:** žádná karta, příkaz jen odpoví, že cesta neexistuje. Ve 3.3.0 karta přišla. Na macOS se to ještě
   nezkoušelo.
3. Totéž s `; echo done` na konci.
   **Čekáte:** karta přijde. Dejte **Reject and stop**.

## 3. Řetěz příkazů zakončený uvozovkami (jen Windows)

1. V pracovní složce založte prázdnou složku `sub`.
2. Pošlete `cd sub && Write-Output "in sub"`.
   **Čekáte:** vypíše `in sub`. Dřív skončil chybou a neproběhl vůbec.

## 4. Předání chatu botovi, kterého bot právě vytvořil

Bot musí mít v **Agent settings → Collaboration** zaškrtnuté předávání a aspoň jednoho spoluhráče.

1. Napište: „Create a new agent named James that recommends TV series, add it to your teammates and hand this chat
   over to it.“
2. **Čekáte:** ve stejném běhu přijde karta **Transfer this task?** a po **Transfer to James** chat převezme
   James. Dřív Relay odpověděl „This bot is not an allowed teammate“.

## 5. Běh se už nezasekne na složce

1. V Auto módu napište: „With one command make a folder relay-test-tree with 40 small text files in it, and give
   that folder as the command's output. Then tell me how many files it holds.“
2. **Čekáte:** bot normálně odpoví, běh neskončí jako „Needs attention“. Zapište si, jaký model jste použil.

## 6. Jev vypnutý

1. Nastavení → **Answer checks** → vypněte **Use Jev**. Zadejte botovi úkol o několika krocích.
2. **Čekáte:** v krocích běhu není „Checking the plan with Jev“.
3. Jev zase zapněte: krok se objeví jako dřív.

## 7. Rozhodovací model Jev vedle chatovacího modelu na GPU

Potřebuje grafiku NVIDIA a místní modely a s opravdovými modely se to zatím nezkoušelo vůbec. **Nejdřív si uložte
práci a nemějte načtený velký model**: počítač s PAIR se pod velkou zátěží GPU restartoval.

1. **Decision model** nastavte na **This computer** a adresu nechte prázdnou.
2. Načtěte chatovací model a položte botovi otázku.
   **Čekáte:** řádek rozhodovacího modelu v **Local models** přejde přes **Starting…** na **Running for Jev** a
   aplikace přitom dál odpovídá.
3. Zadejte týmu úkol s nástroji.
   **Čekáte:** odpověď dostane známku od Jeva, ne **Jev: unavailable**.
4. Poznamenejte si, kolik paměti má GPU, který chatovací model běžel, co ukazoval řádek a řádky `jev.local_server`
   z logu (`%APPDATA%\spark-chat\logs\spark-chat.log` na Windows).

## 8. Ukončení s neuloženým textem

Na Windows a Linuxu jen kontrola, že se nic nerozbilo. Na Macu je to oprava a zkouška tam bude první.

1. **Show files → Edit file**, napište písmeno a zavřete okno křížkem.
   **Čekáte:** okno zůstane i s textem.
2. Uložte nebo zahoďte změny.
   **Čekáte:** chaty i **Tasks** se dál načítají.
3. Na Macu zopakujte krok 1, ale místo křížku dejte Cmd+Q nebo Quit v menu aplikace.
   **Čekáte:** okno zůstane, a po uložení nebo zahození se chaty i **Tasks** dál načítají. Ve 3.3.0 se tady
   přestaly načítat.
4. Zavřete okno bez neuloženého textu.
   **Čekáte:** Relay se ukončí a po startu je vše na místě.

## 9. Podle počítače

- **Windows na procesoru Intel nebo AMD (x64):** instalátor x64 se zatím na skutečném x64 nezkoušel.
  1. Instalace a spuštění projdou bez zvláštní instalace Node.
  2. Chaty, nastavení botů a pracovní složka přežijí aktualizaci.
  3. Nastavení → O aplikaci ukazuje 3.4.0 a diagnostika x64.
  4. Krátký chat s cloudovým modelem funguje.
  5. **Stop** zastaví běžící úlohu a ta zůstane zastavená, dokud ji sami nepustíte dál.
- **Linux nebo Mac, kde Python nebo Node.js neprojde kontrolou** (Python starší než 3.10 nebo bez venv, Node.js
  starší než 22.20 nebo bez npm):
  1. Napište botovi, který programuje: „Prepare the Python environment for this folder and tell me exactly what
     the step said.“
  2. **Čekáte:** krok **Preparing the development environment** skončí chybou, která řekne, co našel a proč to
     nestačí. Bez Pythonu začne „No Python was found on PATH.“ Ve 3.3.0 tam byla jen věta o stahování pro
     Windows.

## Volitelně

- **Režim „nikdo neodpovídá“:**
  1. Zavřete Relay.
  2. Spusťte ho z terminálu s proměnnou:
     - Windows (PowerShell): `$env:AGENT_NOBODY_ANSWERS = "1"` a pak `& "<cesta>\Relay AI.exe"`
     - Linux a macOS: `AGENT_NOBODY_ANSWERS=1` před cestou ke spustitelnému souboru aplikace
  3. V **Approvals: auto** pošlete na Windows
     `Remove-Item -Recurse -Force relay-test-no-such-folder,C:\relay-test-no-such-folder`, na Linuxu a macOS
     `rm -rf {relay-test-no-such-folder,/relay-test-no-such-folder}`.
     **Čekáte:** žádná karta a bot oznámí, že krok vynechal.
  4. Potom Relay zavřete a spusťte normálně, jinak by odmítal všechny karty.
- **Model, který ignoruje vypnuté přemýšlení:** jen pokud máte GLM-5.3-Flash za vLLM.
  **Čekáte:** běh neskončí „Limit reached“ bez jediného volání nástroje.

## Když něco selže

Pošlete:

- export běhu z **Run details** (**Download diagnostic run record**),
- systém a procesor počítače, model a spojení,
- přesný text příkazu a jestli přišla karta.
