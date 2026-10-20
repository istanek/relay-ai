# Chrome browser pairing and tab control

Extension 0.3.4 requires the matching Relay AI preview or a fresh Fixer export.
Pair the browser once. There is no per-page Share or Connect button.

## Česky

1. V Relay otevři **Share screen > Pair Chrome browser**, stáhni rozšíření
   a rozbal ho do stálé složky. V `chrome://extensions` zapni režim pro vývojáře
   a načti tuto složku přes **Load unpacked**.
2. V rozšíření vlož jednorázový kód z Relay a klikni **Pair browser**.
   Párování funguje i na `chrome://extensions`; nečte žádnou stránku.
3. Zavři rozšíření. Otevři web a napiš zadání do Relay. Aktivní karta se
   připojí automaticky. Pro každou další stránku ani kartu už nic v rozšíření nemačkej.
   Použij model, který přijímá obrázky.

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

In Relay choose **Share screen > Pair Chrome browser**, copy its one-use code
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
