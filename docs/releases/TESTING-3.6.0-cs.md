# Co otestovat na Relay AI 3.6.0 (česky)

Krátký český seznam pro ruční zkoušku 3.6.0. Podrobnější anglická verze je v [TESTING-3.6.0.md](TESTING-3.6.0.md).
Napište, co jste viděli, i když to sedí.

Instalátory jsou u vydání [v3.6.0 na GitHubu](https://github.com/istanek/relay-ai/releases/tag/v3.6.0) a na GitLabu.
Na začátek: Nastavení → O aplikaci (**About**) ukazuje **3.6.0** a chaty, boti a pracovní složka zůstaly.

## 1. Chat pokračuje po zavření Relay

1. Zapněte **Approvals: auto** a zadejte něco na pár minut, třeba: „Napiš do složky recepty pět receptů, každý do
   vlastního souboru, a nakonec soubor s jejich seznamem.“
2. Až budou hotové první dva, zavřete Relay a znovu ji spusťte. Na nic neklikejte.
3. **Čekáte:** do chvilky se v chatu objeví **Continued** a bot dodělá zbytek. S lokálním modelem se nejdřív čeká, až se
   model načte.
4. Zadejte něco dalšího, dejte **Stop** a Relay zavřete a spusťte. **Čekáte:** zastavený úkol zůstane stát.
5. Kdo to nechce: Settings → **Agent** → **Advanced settings** → **Let chats go on after Relay was closed** vypnout.

## 2. Výpadek spojení

1. Během práce bota s modelem ze sítě nebo z cloudu vypněte na minutu síť.
2. **Čekáte:** řádek **Waiting for the model connection** s důvodem. Po zapnutí sítě práce sama pokračuje.
3. Totéž s uspáním počítače: po probuzení bot pokračuje.

## 3. Lokální model, který skončí

1. Nechte bota pracovat na modelu v tomto počítači a ve Správci úloh ukončete `llama-server.exe`.
2. **Čekáte:** chat napíše, že se model zastavil a Relay ho načítá znovu, a práce pokračuje. Podruhé do půl hodiny už
   ne.

## 4. Přehled agentů

1. Klikněte vlevo na **Agents**. **Čekáte:** stránka se všemi agenty: model, co smí, co dělá, **Settings** a **New
   agent**.
2. Klikněte nahoře v chatu na jméno agenta. **Čekáte:** nabídka, která agenta jen vybírá.

## 5. Model, který se načítá

1. Zapněte načítání posledního modelu při startu (Settings → **Local models** → **Installed**) a Relay znovu spusťte.
2. **Čekáte:** **Your local model is loading** a jméno modelu, ne **Connection unavailable**.

## 6. Dlouhá práce

1. Settings → **Agent** → **Advanced settings**. U nové instalace je limit jednoho běhu 7200 sekund (dvě hodiny). Kdo si
   nastavení dřív uložil, má svou hodnotu, a nové nastaví **Restore recommended limits**.
2. Zadejte práci delší než 15 minut. **Čekáte:** nezastaví se po čtvrt hodině.
