# Chrome browser pairing and tab control

Extension 0.3.8 ships with Relay AI 2.3.0. After updating
the files, choose **Reload** in `chrome://extensions` — an extension that was not reloaded keeps
running the old version (see *Changes in 0.3.5* and *Changes in 0.3.6* below).
Pair the browser once. There is no per-page Share or Connect button.

## Česky

1. V Relay otevři **Chrome > Pair Chrome browser**, stáhni rozšíření
   a rozbal ho do stálé složky. V `chrome://extensions` zapni režim pro vývojáře
   a načti tuto složku přes **Load unpacked**.
2. V rozšíření vlož jednorázový kód z Relay a klikni **Pair browser**.
   Párování funguje i na `chrome://extensions`; nečte žádnou stránku.
3. Zavři rozšíření. Otevři web a napiš zadání do Relay. Aktivní karta se
   připojí automaticky. Pro každou další stránku ani kartu už nic v rozšíření nemačkej.
   Použij model, který přijímá obrázky.

Tlačítko **Chrome** otevře jen připojení prohlížeče; nenačítá seznam oken ani
nesnímá plochu. Samotné párování nevyžaduje zvolený model. Pro jiné aplikace a
plochu slouží ikona **Share screen** vedle tlačítek **Chrome** a **Screenshot**. Jednorázový **Screenshot** je
samostatná příloha. Stávající párování a rozšíření 0.3.7 fungují dál.

Je-li Chrome už vybraným zdrojem chatu, nové zadání ověří aktivní kartu bez
požadavku na konkrétní slovní obrat. Stejná karta zachová existující povolení
ovládání; jiná karta začne pouze prohlížením. Během probíhajícího úkolu zůstává
cíl pevný, aby rozpracované kliknutí nebo psaní nepřešlo do jiné karty.
Nativně sdílené okno ani zdroj jiného bota či chatu se nenahrazuje.

**Allow tab control** povolí posouvání. **Allow clicks, typing and keys without
asking** dovolí další vstupy do vybrané karty bez jednotlivých schválení.
**Stop sharing** ukončí přístup, ale zachová párování. Restart nezachovává
sdílení ani oprávnění k ovládání; další požadavek může znovu připojit aktivní kartu.

Při aktualizaci přepiš soubory ve stejné složce rozšíření a klikni **Reload**
v `chrome://extensions`. Neodinstalovávej rozšíření a nemaž párování.
Starší párování zůstávají platná. Pokud jsi dříve vypnul automatické čtení,
jednou ho v rozšíření zapni. **Forget pairing** slouží k úmyslnému odebrání přístupu.
Jiný profil Chromu nebo aplikace se páruje samostatně.

## English

In Relay choose **Chrome > Pair Chrome browser**, copy its one-use code
and choose **Pair browser** in the extension popup. This works even on an internal
Chrome page: pairing only stores the browser credential and automatic-reading
preference, without tab lookup, debugger attachment, images or input.
Relay confirms pairing only after the extension has stored and acknowledged it.
Close the popup; later page requests require no extension interaction.

With automatic reading enabled, an interactive request can select the active
tab in the last-focused Chrome window. The model may choose this tool using the
meaning of the request; there is no required phrase. In a chat already using
Chrome, a new user turn checks the active tab once before reading its page.
An unchanged tab keeps its grant; a different tab starts read-only. The chosen
tab stays fixed during that task. Native sources and other chats/bots are never
implicitly replaced. Scheduled runs and delegated workers cannot request this.

Pairing survives updates, normal navigation and restarts. Stop sharing does not
forget it. The popup contains pairing/status, the automatic-reading preference
and Forget pairing, with no manual Share/Connect tab action. Existing credentials
remain valid; an explicitly disabled automatic preference stays disabled.
Startup alone never captures a page. The watcher only checks for authenticated
short-lived Relay invitations while waiting.

Viewing and control remain separate. New connections start read-only. Normal
public navigation, including another origin, retains viewing, but old document
coordinates cannot authorize input in a new document. Internal/protected pages,
local files and loopback addresses cannot be read or controlled. No native input
or private browser is substituted after a Chrome failure.

Temporary image failures preserve the connection. A prolonged frame gap removes
stale images and input permission and waits up to five minutes for a fresh frame.
Recovery never repeats uncertain input or restores a revoked grant.

## Connected form workflow (0.3.2)

Update both Relay and the extension, then reload the existing extension at
`chrome://extensions`. Pairing remains saved; fresh Fixer exports include the
updated runtime. A selected Chrome tab remains the target for the current user
turn, including after a disconnect. The agent cannot silently substitute the
private browser; Stop sharing followed by a new request releases that choice.

For a visible text/number input or textarea, including accessible child frames,
`fill` clicks the field
and replaces its entire value with trusted Chrome input. It uses the same exact
approval or explicit session input grant as typing. `type` still inserts into the
focused field. Fill rejects overlays, password/readonly/disabled fields and
inaccessible or transformed frames and shadow targets before input.
The captured document binding includes child-frame navigation; iframe owners,
positions and focus are checked before every input event. It never edits page values
through JavaScript. Tab/blur and form submission remain separate actions; inspect
a fresh frame after recalculation before claiming the result.

## Changes in 0.3.8

Forgetting a paired browser can overlap creation of a new pairing invitation.
If that restart closes the proof request's connection, the extension retries
the proof fetch once within the original two-second deadline. The server must
still authenticate its response before the extension sends a forgetting proof.
HTTP refusals and invalid proofs are not retried; the one-use forgetting request
is never replayed. Local pairing is removed even when Relay cannot confirm it,
and the existing unconfirmed-forgetting message remains available.

## Changes in 0.3.7 (2026-10-21 audit)

**Česky.** Rozšíření zmenší snímek stránky tak, aby delší strana měla nejvýš 1600 px (celý obraz,
nic se neořízne, souřadnice 0..1000 platí dál). Na displeji s vysokým DPI byl snímek přes 2 MB,
Relay ho odmítl jako nečitelný a sdílení pozastavil. Snímek, který je příliš velký i po zmenšení,
se hlásí jako `image_too_large`: sdílení se pozastaví, tab zůstane připojený. Když Relay neběží nebo
nečeká na čtení stránky, rozšíření se ptá po 4 a pak po 8 s místo stále po 2 s.

Relay teď pozná staré rozšíření. Porovná verzi, kterou hlásí každé nové připojení, s verzí v
`manifest.json`, kterou sám přibaluje. Když běží starší (nebo žádnou nehlásí, 0.3.0-0.3.4), zapíše
`chrome.extension.outdated` a u ovládání Chrome ukáže „Reload Relay Tab in chrome://extensions
(expected X, running Y)". Samotné přepsání souborů nestačí: Chrome běží se starým kódem, dokud
nedáš **Reload**.

Krátký výpadek snímku z Chromu už nebere povolení ovládat tab (20. 10. se sdílení za 50 s
sedmkrát pozastavilo a uživatel musel ovládání sedmkrát znovu zapnout). Pauza dál zahodí starý
obrázek, takže nic se nepošle, dokud Relay stránku znovu nepřečte. Povolení skončí, když pauza
trvá déle než 30 s, když se zrovna odesílal vstup, nebo při čtvrté takové pauze za sebou bez úspěšné
akce mezi nimi. Pauza během čekání na schválení nebo při čtení snímku po akci povolení nebere;
schválenou akci ale zruší (nepočítá se jako zastaralý pokus) a agent musí stránku přečíst znovu.
**Stop control** jde během pauzy použít.

Spárování: **Forget pairing** v rozšíření se k Relay dostane jen tehdy, když Relay zrovna čeká na
čtení stránky; jinak popup napíše, že to Relay nepotvrdil. V Relay je **Chrome > Forget
paired browsers**, které zapomene všechny spárované prohlížeče na straně Relay. Když na požadavek
o stránku žádný tab neodpoví, Relay už netvrdí „spárování je uložené": řekne, jestli se rozšíření
vůbec neozvalo, nebo se ozvalo se spárováním, které Relay nezná (bylo odebráno nebo je Chrome
spárovaný s jiným Relay či Fixerem), a že je potřeba spárovat znovu.

Schvalování jednotlivých akcí už nezruší blikající kurzor ani malý spinner jinde v okně: kliknutí a
vyplnění pole vyžadují nezměněné okolí bodu, psaní a klávesy v nativním okně téměř celý snímek
beze změny; v Chromu s rozšířením 0.3.5+ psaní a klávesy hlídá rozšíření (dokument, viewport, posun).

**English.**

- Capture: a frame whose longest side exceeds 1600 px is scaled whole (OffscreenCanvas in the
  worker; never clipped, so normalized coordinates keep their meaning). A frame still over 2 MB is
  not captured again within the same read; it is posted as `read_unavailable` with detail
  `capture:image_too_large`, so an older Relay pauses as before and this one logs
  `screen.sharing.paused` with reason `chrome_image_too_large`.
- Watcher: a probe that Relay did not answer at all (`tryAutomaticConnect` returns
  `unreachable: true`) doubles the next wait, 4 s then 8 s at most; any answer, including a
  refused proof or a live session, restores 2 s. About 10,800 instead of 43,000 refused loopback
  connections a day; a page request is still picked up within 8 s of its 40 s window.
- Outdated extension: `electron/main.js` reads the bundled `extensions/relay-tab/manifest.json`
  version (`bundledExtensionVersion`) and passes it to the bridge. Each new session compares the
  reported version numerically (no version counts as older). An older one logs
  `chrome.extension.outdated` `{ expected, running }`, and the page shows the Reload banner from
  the `relay-chrome-extension` event and from `/api/screen` capabilities (`chromeExtension`), so
  it stays visible after that tab disconnects. Reading and input are not refused; the banner only
  names the cause before old extension code can look like a new Relay bug.
- Read pauses keep the control grant (`lib/integrations/sharedScreen.ts`): `chrome_read_unavailable`,
  `chrome_capture_gap` and `chrome_image_too_large` drop the image, the observation and any
  post-input barrier, but not `share.control`. While paused, `control_shared_window` answers with
  the paused message without counting a stale attempt. The grant still ends with input in flight
  (`inputInFlight`, only around the bridge's `execute`; `busy` also spans the approval wait and the
  result frame read, and a pause there keeps the grant - the approved action is canceled by the
  `frameGeneration` check, not counted as `read_replaced`), a pause over 30 s (`screen.control.revoked` `pause_too_long`, checked on the next
  access), the fourth read pause each within two minutes of the last without a successful action,
  or any other pause reason. Native windows always lose control on a pause.
- Pairing truth: the bridge records, per automatic invitation, whether the extension asked for a
  proof (`invitation()`: `none`, `rejected` for a credential this Relay does not know, `accepted`),
  kept after the invitation ends. `lib/integrations/chromeAuto.ts` words a read that no tab answered from it
  (`no_contact`, `pairing_unknown` in `lib/integrations/chromeReadEnd.ts`), only for the invitation that request
  began (`chromeInvitationProof`). `/api/screen` `chromeForget` stops a Chrome share and calls
  `forgetBrowsers()` (trust store `forgetAll`, port kept). The extension's `forget()` reports
  `forget_unconfirmed` when `/forget` did not answer OK.
- Approval tolerance (`lib/integrations/sharedScreen.ts`): each frame gets a 400 x 400 RGB copy when it
  arrives (sharp, about 10-20 ms). Where an approved action used to need a byte-identical JPEG, a
  click or fill now needs at most 2% of the pixels changed (by more than 24 levels in any colour
  channel; greyscale let a same-brightness red button replace a green one) within 5%
  of the frame around its point, and a native type or key at most 0.1% across the frame. A copy
  that is not ready or a frame that cannot be decoded counts as changed; after approval the copies
  are awaited first. A Chrome type or key with a scroll-bound binding is not compared at all: the
  extension re-checks document, viewport and scroll before input, as in session mode.

## Changes in 0.3.6 (Relay in front of Chrome)

**Česky.** Relay může zůstat v popředí a Chrome může být zakrytý nebo minimalizovaný. Windows
dřív hlásil zakryté okno Chrome jako skryté, Chrome přestal stránku vykreslovat, scroll čekal na
vykreslení, které nepřišlo (`execute:operation_timeout`), a snímky se zasekávaly. Rozšíření teď
po dobu sdílení drží sdílený tab „viditelný" (emulace fokusu přes debugger, stejně jako to dělá
Playwright). Stránka si proto po dobu sdílení myslí, že je vidět a má fokus: videa a animace na ní
běží dál. Platí jen pro sdílený tab, jen dokud je v Chrome aktivní, a končí s koncem sdílení.
Když uživatel v Chrome přepne na jiný tab, scroll se provede bez vykreslování (posune to, co by
posunulo kolečko), a snímek, který se zasekne, se po 0,7 s vyžádá znovu.

**English.**
- On attach, and again after each top-level navigation, the extension sends
  `Emulation.setFocusEmulationEnabled {enabled:true}` to the shared tab. Chromium then holds a
  visible capturer on the tab (`content/browser/devtools/protocol/emulation_handler.cc`), so the
  page stays visible and rendering while its window is covered or minimized. Detaching releases it.
- Only while the shared tab is the active tab of its window: Chrome can hang a screenshot of a
  focus-emulated background tab (crbug.com/377715191). On any tab switch (`tabs.onActivated`), a
  tab moved between windows (`tabs.onAttached`) and when connecting, the extension asks Chrome
  whether the shared tab is active now. Calls are serialized and only the latest wish is sent; a
  navigation re-assert never overrides a newer "off"; after a failed call Chrome's state counts as
  unknown and the next wish is always sent.
- Whether a scroll is a wheel or an isolated-world scroll is decided only after authorization and
  the binding check, immediately before the input: a wheel is sent only while rendering is both
  wanted and confirmed.
- Without rendering (background tab, or focus emulation refused) a `scroll` is performed from an
  isolated world: the innermost element under the point that can move that way, else the page,
  `scrollBy({behavior:'instant'})`. It goes through the same authorization and binding checks as
  any input; no wheel is sent, because Chrome would wait for a frame before sending it.
- A screenshot not back within 700 ms is requested a second time; the first image to arrive is
  used (a minimized window can hold a screenshot until the next request).
- Measured on Chrome 155 (ARM64) with a hidden window: without these, wheel never completed and
  screenshots alternated between timeouts; with them, wheel 15-45 ms and screenshots 60-90 ms.
- Side effect: while shared, the page sees itself as visible and focused, so its videos and
  animations keep running even when Chrome is covered.

## Changes in 0.3.5 (2026-10-20 incident)

**Česky.** Po aktualizaci souborů rozšíření klikni v `chrome://extensions` na **Reload**.
Starší rozšíření, které zůstane zapnuté, se teď v logu ukáže jako `legacy_extension_disconnected`
místo obecného odpojení, a Relay vypíše, že je potřeba ho znovu načíst.

- **Žádný náhradní prohlížeč, ani když čtení selže.** Když tah sáhl na Chrome (`read_chrome_tab`,
  i neúspěšně), soukromý prohlížeč a předání jinému botovi jsou až do další zprávy uživatele
  nedostupné — v nabídce nástrojů i při volání. Dřív to platilo jen jako věta v promptu.
  **Continue task** tah nepřeruší (je to pokračování, ne nová zpráva). Pokud čtení v tahu ještě
  doopravdy neproběhlo (např. model poslal špatné argumenty) nebo uživatel dal Continue, model smí
  `read_chrome_tab` zkusit jednou znovu; po skutečném neúspěšném čtení ne.
- **Pravdivý důvod.** Model i banner dostanou skutečnou příčinu konce sdílení (např. „rozšíření
  se odpojilo", „tab byl zavřen", „uložené spárování nejde použít") místo jedné věty „změnil se
  chat, bot nebo model". Banner se ukáže i tehdy, když na čtení zrovna čekal model.
- **Pomalý model a kliknutí.** Rozšíření teď před prvním vstupem ověřuje i pozici posunu stránky.
  Psaní a klávesy proto smí v Chromu vycházet z obrázku starého až 60 s; kliknutí a vyplnění pole
  také, ale jen dokud nejnovější snímek vypadá úplně stejně (rozšíření nevidí posun uvnitř panelů,
  např. ve webmailu, obrázek ano). Jinak platí 15 s. Prošlý obrázek se odmítne a nepočítá do dvou
  pokusů pro „měnící se okno"; po třech prošlých pokusech bez úspěšné akce mezi nimi se ovládání
  pozastaví s pravdivým vysvětlením. Akce, která stránku posune sama (PageDown, Tab na pole níž),
  se dokončí — posun se hlídá jen před prvním vstupem. Snímek pořízený během scrollování se zopakuje
  a sdílení ani ovládání nepozastaví (stránka, která se posouvá bez přestávky déle než 15 s, se
  pozastaví jako při každém výpadku snímků). Neúspěšné vyplnění pole (nic nebylo odesláno) obrázek
  nespotřebuje.

**English.** Reload the extension in `chrome://extensions` after replacing its files.

- A turn that called `read_chrome_tab`, even unsuccessfully, withholds the private browser and
  `handoff_to_bot` until the next user message, in the catalog and at execution
  (`lib/integrations/browserTarget.ts`). It was previously prompt text only. Continue task does not open a new
  turn: the first user message of a run started with resume is skipped. While `read_chrome_tab` can
  still start (no read was really attempted, or after Continue) the note allows one plain retry;
  after a real attempt it says not to retry.
- A read that does not complete reports its real cause (`lib/integrations/chromeReadEnd.ts`); the bridge
  settles a pending read with its own end code before the page reports anything. `electron/main.js`
  queues the page's disconnect event before settling the read, so the cause banner is shown even
  when a read was pending — also when the tab ended before the page's status poll had seen it
  connect. An unusable saved pairing is reported as `not_paired`.
- The extension binds `pageX`/`pageY` into the snapshot, up to the first input event of an action
  only (its own keyDown or focus may scroll the page). The bridge marks such bindings
  `scrollBound: true` — a fixed flag, the snapshot stays private. In session mode a scroll-bound
  observation may be up to 60 s old for `type` and `key`, and for `click` and `fill` only while the
  newest frame has exactly the observed pixels: the binding covers the root scroll position, not a
  panel scrolled inside the page. Otherwise, and for native windows and 0.3.4, 15 s. `expired` no
  longer counts toward the two-strike pause for a changing window; three `expired` refusals without
  a successful action between them pause control with their own message. A capture that sees only
  a scroll between its before and after snapshots is reported as `frame_changed`, which Relay
  retries without pausing the share (a page that never stops scrolling for 15 s still pauses as any
  capture gap does). A fill refused before input (`field_not_editable`) keeps its
  observation.
- The extension reports its version on `/pair` and `/reconnect`, posts `protected_target` and
  `transport_error` instead of collapsing them into `operation_failed`, and adds a fixed `op:step`
  detail. `chrome.sharing.started` and `chrome.sharing.ended` log `extensionVersion`, `ageMs`, `op`
  and `detail` — fixed codes only, never a URL, title or pixels.
