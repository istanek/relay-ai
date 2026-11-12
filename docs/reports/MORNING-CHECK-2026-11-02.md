# Relay: ranní kontrola paměti

Tato změna navazuje na verzi 2.4.0. Nevytváří nový instalátor a nemění soubory
nainstalované aplikace. Připravený místní náhled používá tvoje stávající nastavení
a historii, proto nejdřív zavři nainstalovaný Relay.

## Spuštění na tomto Windows počítači

Spusť `C:\Claude\Spark_Chat\sparkai\Spustit-Relay-AI-Nahled.cmd`.
Otevře samostatně sestavenou aplikaci z
`.release/memory-project-preview-2026-11-02-v2`.

Na jiném počítači je potřeba sestavit zdroje z aktualizovaného `main`; místní
buildy, databáze a `node_modules` se přes Git nepřenášejí. Po obvyklém `npm ci`
spustí `npm run app` produkční build a aplikaci. Nativní macOS/Windows ARM64
provedení této změny stále vyžaduje ověření na příslušném stroji.

## Co vyzkoušet

1. **Učení konkrétního bota.** Dej Mie krátký úkol a jasnou trvalou projektovou
   preferenci. Po dokončení rozbal **Memory** pod runem. Uvidíš skutečně uložené
   poznámky jednotlivých botů, případně poctivou informaci, že nic nového
   neuložili. Ukládání na pozadí může krátce dobíhat; další úkol na něj nečeká.
2. **Sdílení v projektu.** V nastavení Mii otevři **Instructions → Memory &
   history → Shared project knowledge**. Přidej třeba „Název projektu je
   Noční Sova, hlavní barva #48D6BC“. V novém chatu ve stejné pracovní složce se
   zeptej Sparka na název a barvu. Osobní poznámka bez výslovného sdílení tímto
   způsobem ostatním botům přístupná není.
3. **Použití při práci.** Požádej Miu o jednoduchou HTML stránku podle uložené
   konvence, bez opakování konkrétního názvu a barvy v promptu. Ověř skutečný
   soubor/náhled a v **Memory → Memory supplied to this run** zkontroluj, že
   dostala sdílenou poznámku. Samotný seznam dodaného kontextu není záruka, že
   model požadavek správně splnil.
4. **Změna, oddělení a zapomenutí.** Změň barvu, ověř nový úkol a restart.
   Jiná pracovní složka sdílenou poznámku dostat nemá. Po jejím smazání zkus nový
   chat: ve starém mohou hodnoty zůstat v dřívějších odpovědích. U poznámky
   sdílené tlačítkem **Share with project** odstraní zapomenutí původní osobní
   poznámky i její sdílenou kopii.

## Co zůstává oddělené

- Jev nepřepíná automaticky modely; čtyři dostupné historické úkoly nestačí ke
  kalibraci jeho rozhodování.
- Znalosti jsou lokální pro tento profil a projekt. Obsidian při zapnutém
  automatickém zálohování dostává snímky; nejde o obousměrnou synchronizaci.
- Firemní OAuth experimenty nejsou součástí změny. Nejsou publikované přihlašovací
  údaje, osobní chaty ani testovací profily.
- Linux/DGX backend, vzdálené ovládání a mobilní klient zůstávají navazujícími
  milníky podle [dohodnutého plánu](REMOTE-LINUX-ROADMAP-2026-10-30.md).

Podrobnosti a skutečné výsledky jsou v
[popisu sdílených znalostí](../SHARED-PROJECT-KNOWLEDGE.md) a
[záznamu evaluace](MEMORY-EVALUATION-2026-11-02.md).
