# What Relay AI does

A guide for someone who is going to *use* the app. It says what is there, what it will ask you
before doing, and where the limits are. For installing and configuring it, read the
[README](../README.md); for how it is built, the [architecture](ARCHITECTURE.md).

Nothing here is aspirational. Where something is limited, the limit is named.

---

## In one paragraph

It is a chat window with a team of agents behind it. They can read and write files in a folder you
choose, run commands, search the web, read your Gmail, Drive and Calendar, generate images, browse
pages, and hand work to each other. They run against whatever model service you point them at —
a local llama.cpp server on this machine, Ollama, or a cloud endpoint. Everything is stored
locally in SQLite; nothing goes anywhere you did not configure.

---

## The team

**Search previous chats** with **Search** under **New chat**, or press
**Ctrl+K** (**Cmd+K** on Mac). Search covers titles and visible messages across
all bots, including Czech text without diacritics. Each match shows its bot and
a short excerpt. Opening a match selects that chat and scrolls to the message;
your current draft is kept. Search runs locally and does not send history to a
model. Internal tool records and hidden coding-worker chats are not searched.

An empty chat offers three ways to begin under its message box: **Explore a topic**, **Build
something** and **Work with a file**. Each writes the opening words of a request into the box
and sends nothing. Below them, **Pick up where you left off** lists up to three of the bot's
recent chats, one that waits for your approval first.

Six bots come with a fresh profile. They are starting points, not fixtures — edit any of them,
or make your own, up to 20.

| | What it is for |
|---|---|
| **Spark** | Coordinator and generalist. Does simple things itself, plans the rest, and knows who to give each piece to. |
| **Elon** | News and signal. Web and X.com, time-windowed digests, "what's new with X". Says what is confirmed and what is single-source. |
| **Einstein** | Deep research. Papers, specifications, hard analysis. Bottom line first, with a stated confidence and what would change it. |
| **Picaso** | Images and graphic design. Writes the prompt, generates, then *looks* at the result before handing it over. |
| **Mia** | Code. Websites, scripts, debugging, builds. Records acceptance checks before it writes, and a change is done when the checks pass. |
| **Fixer** | Computer diagnostics, Windows ARM64 compatibility, installation troubleshooting and repairs you approve. Starts read-only. |

The bot menu in the header switches between them, and each keeps its own list of conversations.
Open **•••** beside a chat to rename or delete it. Chats with saved notes show what will be removed.
A deleted chat leaves the list immediately. For ten seconds you can choose **Undo**, or open **Options**
to delete it now or remove it from daily backups as well. Removing backup copies is off by default.
The timer pauses while you use the bar with a pointer or keyboard. Closing the window commits the deletion.
If the deletion fails, Relay restores the chat to the list and explains why. Portable Fixer has no daily backups.

**Agents** in the sidebar opens a page of all agents: each one's model, what it may do and what it does now.
**Settings** in an agent's row opens its profile, instructions, memory, teammates, model, permissions and
versions, **Open chat** goes to its chat, and **New agent** creates one. The agent's name in the header is the
quick way to choose another agent; **Manage agents** there leads to the same page.
**Team** in the header opens the current task's map. On a desktop,
**Session** stands beside the chat whenever the side panel is closed, also while a task works.
**Team** stays closed until you open it; left open, it stays open for the next task. A chat you
open again shows the picture or document its last answer left, in the side panel's **Files** tab,
in Session's place. Close the panel and Session stands there again; the panel also closes with
your next request, unless you picked a tab or a file in it or edited the document. Tick
**Open Team with chats and new tasks**, at the foot of the Team view, to have it open by itself
when work starts and when you open a chat with a previous run; such a chat then opens on Team and
the file waits under **Files**. On narrow screens, open **Team** when you need it. Running chats
and chats waiting for review have status indicators. **Tasks** opens the schedules. Open a row for
its instructions, permissions, history and schedule controls.

A bot has a name, an avatar, a specialty, personality instructions, optionally its own model and
connection, and a list of teammates it is allowed to involve.

**A bot's changes are kept and can be taken back.** Every saved change of a bot leaves a version:
one you made, one a bot made through its tools, and one an import made. The **Versions** tab of the
bot's settings lists them, the newest first, with who made each and what it changed. **Restore**
brings a version back: its name, instructions, model, teammates and tools. It does not change
computer access, and it is saved as a version of its own, so a restore can be taken back too. The
newest 50 versions of each bot are kept.

**Spark can build bots for you.** Ask for one in conversation and it creates the profile — name,
specialty, instructions, avatar, tools — and can edit an existing one. The tools for this join
the catalog only when a conversation is about building a bot, so they cost nothing the rest of
the time. Say "bot" once, or name the specialty you want changed ("change Elon's specialty to
general research"); a bot's name alone is not enough, and without the tools the bot answers that
it cannot.

### Fixer's access to this computer

Open **Agents**, then **Settings** in Fixer's row and **Tools & access → Computer access**.
It can inspect fixed OS, CPU,
memory and executable-presence diagnostics, read the shared workspace, and read up to
eight additional folders you explicitly select. **Add folder** opens the system folder
picker in the desktop app; browser sessions accept a typed path. Canceling the picker
changes nothing; **Save bot** applies the selected folders. Runtime presence does not prove that
a program works or that its version is compatible.

Enable **Allow repair commands** to offer shell commands and managed Python/Node
runtime setup. Every command or installation waits for confirmation, including in
global Auto mode. The approval card explains this and offers **Approve once**, without
an option to turn off future checks. Commands run with your normal OS permissions and can reach
beyond those folders; the workspace is not an OS sandbox. No administrator access
is granted automatically. Verify a repair with a separate approved diagnostic command.

Troubleshooting profiles cannot delegate actions, install MCP/skills, modify bots,
or run automatic project checks through other tools. Their protection stays enabled;
disable repair commands or remove folders to reduce access. Importing a profile resets
its repair permission and machine-specific folder grants. Existing installations get
Fixer once without replacing your bots; deleting Fixer keeps it deleted.

### Export Fixer to USB

Open **Settings → Import & export → Portable Fixer** in the Windows desktop app.
Choose a saved connection and model, enter an export password twice, choose the
USB folder, then select **Export Fixer app**. The export includes the app, Fixer's
icon and that connection's existing API key encrypted with the password. Progress
and cancellation are available. It creates a new folder without replacing an
existing export. ARM64 Relay AI exports ARM64 Fixer; x64 Relay AI exports x64.

Keep the entire exported folder together and open **Start Fixer.cmd**. It prepares
a local copy under `%LOCALAPPDATA%\Relay AI\Fixer`, then reuses it on later starts.
It adds **Fixer** to Start/Windows Search and **Settings > Apps > Installed apps**.
The Start shortcut works without the USB drive. Uninstall offers to keep or delete
Fixer's local chats, connections and workspace; Relay AI and the USB export stay intact.
Chats and workspace stay in that local copy. Unlock the
connection with the export password at each launch. No Node.js installation is
needed to start it. Repair commands and folder access start disabled; main-app
chats and other credentials are not copied. **Export connection only** downloads
an encrypted JSON for an existing Fixer. See **Test connection** in Fixer's
**Connection & access** to check the unlocked connection.

**Lock connection** keeps the encrypted key for the next password unlock.
**Forget saved key** clears the saved connection in that copy; it does not revoke
the provider key. Restore it by importing **Fixer connection.json** from the
original export. `portable-manifest.json` describes the app and contains no key.

Fixer and every bot in Relay AI accept image files and images pasted with
**Ctrl+V**, with a preview before Send. **Add source → Chrome** opens the browser connection
controls directly, without listing or capturing desktop windows. Pairing and
managing the browser connection do not require a model. **Screenshot** attaches
one frame from a window or display you choose. **Share screen** in the same menu
makes a recent frame available to
the selected bot in that chat, refreshed about every three seconds. A model with
image input is required; known text-only models prompt you to choose another.
**Stop sharing**, changing chats/bots/models, connection lock or computer suspend
ends access. Sharing does not start autonomous monitoring while idle or silently
give another bot access.
When you send a request without an attachment while sharing, the app supplies the
current frame to the bot before its first answer. You can ask to summarize the
visible article without repeating "look at my shared screen". Explicitly supplied
material takes precedence, and the bot must obtain missing portions before claiming
to have read a whole article.
In a long screen-sharing chat, once the context fills, earlier frames are named
instead of sent again, before any earlier message is shortened or dropped. The
newest frames keep their pixels.
The Windows picker labels windows with their application when available and lists
minimized windows separately. Returning to the open picker refreshes the list;
already selectable windows do not also appear under Restore. **Restore** opens only
that chosen window, or refreshes its entry if already open; select it afterwards
to share. On Windows 10 2004 and newer, monitor capture excludes the
Relay/Fixer chat window so it does not cover the content underneath. Protected
windows remain excluded.
Keep a shared window restored and switch back to Relay/Fixer instead of minimizing
the source. Minimizing can stop new images. A temporarily unavailable live stream
shows **Paused**, removes the old image and disables control. Restore the
same window within five minutes: viewing resumes only after a fresh frame;
control needs enabling again. If Windows ends the stream, the app explains how to
restore the window and select **Share screen** again. No window is automatically
restored by screen reading, and cached pixels are not a new observation.

On Windows, sharing a **window** also offers **Allow window control**. This is
separate from viewing: enabling it permits repeated scrolling in this window for
this bot and chat until control stops, without another prompt in Ask or Auto mode.
Clicks, typing and individual keys require **Approve once** by default, even in
Auto. Their approval shows the target and exact action. If you prefer, enable
**Allow clicks, typing and keys without asking** while control is active. That
permits those inputs, including Enter, in the current shared window for this bot
and chat until control stops. It starts off and is not remembered after restart.
Turning it off restores individual approvals and cancels any pending action under
the previous permission. It does not change shell-command approvals or give
administrator access. In a terminal window (Windows Terminal, PowerShell, cmd,
WSL, SSH and similar), typing and Enter still ask each time, because they can
run commands; the approval says when the typed text is a command that would also
pause a shell command in Auto mode. In an editor with a terminal panel (VS Code,
Cursor, Visual Studio, JetBrains IDEs and similar), Enter still asks each time:
Relay cannot tell whether the terminal panel has focus, nor check the line typed
there, so look at the window before approving. **Stop control** keeps the read-only stream; **Stop sharing**
revokes both. The agent must inspect a fresh frame before acting and inspect the
result afterwards. An accepted input is not proof that a page moved: the agent
must compare the next image. Cancellation messages name the actual action and
reason, so a canceled click is not reported as a failed scroll.
After input, the app requests a new frame immediately and includes it in the tool
result, so the bot can inspect it without another screen-reading round. Input
still brings the target window forward. Once the new frame arrives, the app tries
to return to Relay/Fixer if it was previously in front; it leaves focus alone if
you switched to another application. Windows can prevent this return. A successful
return requests another fresh frame so the next action does not use an image from
before the focus change. The screen preview and the control permissions are under
**Details**, beside **Stop sharing**. Static page contents do not by themselves pause
sharing; Windows window availability is checked separately from frame delivery.
Scroll and input explicitly allowed for the session tolerate changing pixels,
such as a blinking caret, with the same window and control grant. Session clicks,
typing and keys require an observation no older than 15 seconds; typing and Enter
in a terminal window, which ask each time, have the 60 seconds of an individual
approval. In a Chrome tab
with extension 0.3.5 or newer, which re-checks the page's scroll position before input,
typing and keys accept an observation up to 60 seconds old, and clicks and fills
too while the page still looks the same around the point. Individual
click/type/key approvals still require the observed view: unchanged around the
point of a click or fill, nearly unchanged across a native window for typing and
keys. A blinking caret or a small spinner elsewhere no longer cancels them; in such
a Chrome tab, typing and keys rely on the extension's page and scroll check
instead. Moved/resized windows or revoked permission
require a new inspection or grant. Two stale attempts pause control, as do three
expired observations without a successful action between them; any native
input error also pauses it because input may have partly executed. Viewing remains
available and only the user can enable control again. Monitor sharing stays read-only. The agent
cannot control Relay AI/Fixer approval windows or grant itself administrator
access. Desktop input uses ordinary Windows privileges; it is not an OS sandbox.

### Use your existing Chrome tab

In Relay AI or a freshly exported Fixer, open **Add source → Chrome → Pair Chrome browser**.
Download the extension ZIP, extract it, then open `chrome://extensions`, enable
**Developer mode**, and choose **Load unpacked** to select that folder. Open the
extension on any tab, including `chrome://extensions`, paste the app's pairing code
and choose **Pair browser**. The app shows when the code expires; request a fresh
one if installation takes longer. Once the browser is paired, the app's dialog closes
and the app says **Chrome paired. Ask about your current page in chat.**

With **Connect the active tab when I ask Relay to read a page** enabled in the
extension (0.3.0 or newer), ask the current bot to read or summarize the current
page: the active tab in the last-focused normal Chrome window connects without
opening the extension or pasting a code. It starts read-only and does not replace
an existing shared source. Existing 0.2.0 pairings need only the extension update
and this option enabled once.
**Forget pairing** in the extension removes the saved pairing. Another Chrome
profile or Relay/Fixer installation/profile may need a new code; use **Pair
another browser** in the app and **Pair browser** in the extension. A rare
collision on the saved local port can also require pairing again.
Relay hears the extension's **Forget pairing** only while it waits for a page
request, so the extension says when Relay did not confirm it. **Forget paired
browsers** in Relay's Chrome controls removes every paired browser on Relay's side.
A page request that no tab answered says whether the extension never contacted
Relay, or answered with a pairing Relay does not know (removed, or the browser is
paired with another Relay or Fixer); then pair again.
After you replace the extension's files, Chrome keeps running the old version
until you choose **Reload** in `chrome://extensions`. When a tab connects through
an older extension than the app bundles, Relay logs it and shows **Reload Relay
Tab in chrome://extensions** with the expected and the running version.

The preview uses that existing tab, including its current sign-in, and starts
read-only. **Allow tab control** enables repeated scrolling. Clicks, typing and
keys ask individually unless you enable **Allow clicks, typing and keys without
asking** for this session. These operations stay in the connected tab without
bringing Chrome to the front. Chrome's debugger notification banner is expected.
**Stop control** ends input; **Stop sharing** disconnects the tab. Grants belong
to this chat and bot and do not survive restarting the app.
When Chrome briefly supplies no image, the tab shows **Paused** but keeps
tab control: the old image is dropped and nothing is sent until the page has been
read again. Control ends if that pause lasts over 30 seconds, comes while input
is being sent, or is the fourth such pause without a successful action in between
(within two minutes of the previous one). A pause while an approval is open keeps
control, but cancels the approved action: the agent reads the page again and asks
anew. **Stop control** stays available while paused.

Same-origin navigation and reload preserve the connection, with a new image bound
to the resulting page before more input. Cross-origin navigation, closing the tab
or detaching the debugger disconnects. A later read request connects read-only;
uncertain input is never replayed or implicitly recovered by reconnecting.
Chrome internal/protected pages and
loopback application pages are unavailable. A connection error does not switch to
native desktop input. While your Chrome tab or shared window is the page of the
current request, the agent cannot open another browser in its place: not the
built-in browser, and not a browser, web address or HTML file through a shell
command, an acceptance check or an MCP browser server, also from a coding worker.
Commands that only name a browser, such as checking whether chrome.exe runs,
still run. A page it fetches
itself is marked as a separate, logged-out copy. This preview still needs physical Chrome extension checks
in both applications; the automated fixture uses an isolated app-owned tab.
See the [installation guide](CHROME-TAB-CONTROL.md).

### Changing a teammate’s instructions

Ask the agent to translate or rewrite the instructions of a named teammate. It first reads the saved
wording. You can ask for a preview without changing the profile. For a saved change, Relay checks
that the earlier text is still current. You can also edit the profile directly in **Agents**.

### Hybrid agents

A local agent can get a second opinion from a model on another connection. Turn on **Hybrid agents**
in **Settings → Agent**, select a **Consultation model** and save. The agent chooses when to ask.
The helper can read and advise. Named teammates keep their own model settings.

The separate **Use this model for independent checks** option sends the original request, output
names and verified input files for a fresh comparison without the draft or chat history. Otherwise
the local model handles that comparison. Both options start off. Consultations can share the task,
agent instructions, relevant memory and files the helper reads. Calls count toward the task limit
and the provider may charge for them.

### How work moves between them

- **Handoff** (`handoff_to_bot`) passes the next round to a teammate, with the conversation so
  far, under that teammate's own model and personality. One writer at a time. Serial, at most four
  per run, and **every handoff asks you first**, showing who is taking over and why. Declining
  keeps the original bot working.
- **Delegation** (`delegate_tasks`) gives up to three teammates one bounded subtask each and waits
  for their results. Where a connection is set to serve several requests at once
  (`LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS` in the configuration file), that many of its
  teammates can work at the same time, eight at most. A teammate asked for research, advice or a second opinion reads, searches and
  can try pages in the agent's browser; it cannot write or edit files, apart from the screenshots
  the browser saves. A teammate asked for particular files (Picaso for an image, a writer for a
  text) creates exactly those files and nothing else; teammates with files of their own work at
  the same time. Neither runs commands unless the bot that
  delegates lets a teammate do so for one task, to run the tests or a build and report: such a
  teammate still edits no file, its commands ask for approval exactly as the bot's own would,
  it needs commands among its own tools, and it has the working folder to itself while it works. The
  bot that delegates can also let a teammate split one broad task among up to three teammates of
  its own: those only read and advise, each opening at most ten web pages, nobody below them
  delegates, and the teammate reports what they found as its own result, or writes the file it was
  asked for from it. The caller weighs what comes back. Once a teammate has ended five delegated tasks within thirty days on the model
  it has now, the bot that delegates also reads how they ended: how many came back with a result
  and how many did not. The **Team** map shows the agents involved and the direction of their work.
  Arrows show assigned tasks, results delivered back to another agent and shared context such as
  notes read from the team board. The map shows each recorded handoff, even when the task
  returns to its original owner.
  Each task opens in **By task**. An agent who works for the owner and for another teammate can appear
  on both levels of the tree. Choose **By agent** to give each participant one portrait. Select that
  portrait to inspect the individual assignments and any earlier chats that supplied context. Switching
  views keeps your selected agent and does not send work or replay past transfers.
  The map fits the panel as you resize it. During a task, a light travels along the arrow for each new
  transfer, including later deliveries on the same connection. Finished tasks with recorded transfer
  times have **Replay** below the map. It plays the recorded order with shortened pauses. **Stop replay**
  ends playback. With reduced motion enabled, use **Step through** to inspect one transfer at a time.
  Each agent's card on the map names the model it runs on; a long name is cut short there. Select an
  agent to see its connections, task and status and the model's name in full, or follow a connection
  to its other participant. Repeated assignments are grouped and each has a link to its chat.
  **Show timeline** lists individual assignments in time order. **Show map** returns to the diagram.
- **Automatic task routing** uses one short Jev decision over the permitted bots' descriptions
  and bounded role instructions; when Jev is off or does not answer, the model the chat is using
  decides instead. A local model that is still answering another chat is waited for: the decision
  has 25 seconds of the model's own time, not of the queue. A model that must load first, because
  its router put it to sleep or has not started it, is waited for as well, for up to three minutes.
  Meanwhile a card under the message box says how long it has waited for the routing service and,
  from eight seconds, why: **Choosing who handles this task… its model is still loading or busy.**
  The decision compares the requested topic, depth, deliverable and evidence needs, so quick news
  and deep technical research can reach different specialists.
  Before switching to a different bot, a confirmation shows the current and suggested bots'
  models and connections (plus the reviewer for coding). **Transfer** opens the suggested bot;
  **Stay** keeps this request with the current bot and its model. Cancel or Escape preserves the
  draft and attachments. A request suited to the already selected bot proceeds without a dialog.
  A coding request in the coder's own chat asks too, because the main orchestrator would lead it:
  **… writes it alone** keeps the request with that bot and its model, and **… writes it, … reviews**
  lets the orchestrator plan the work, hand it to the coder and review the result.
  Unclear requests and unavailable routing retain the current chat. If that chat already
  has a coding team, it keeps its reviewer; uncertainty does not silently make the coder work alone.
  A clear request for a direct answer stays with the selected bot.
  Only your submitted message and attachments enter a new chat; earlier history is not copied.
- **Coding cooperation** opens implementation work in the selected coder's chat. The saved main
  orchestrator, or Spark by default, plans, sends work to the coder, reads the resulting source
  and runs its own checks. It records what you asked for before the coder starts and writes its
  checks of a new page after it has read that page. Worker prose and live code appear alongside
  that review. A coding follow-up keeps the same team and chat, even after an intervening
  explanation. Each bot keeps its existing model and connection; a cloud main bot can review a
  local worker's code.
  Workers run one at a time with the same action approvals. The main bot can request repairs
  within the shared request/time budgets; there is no separate fixed repair count for new
  automatic tasks. Continue preserves the task's remaining budget and any older repair cap.
  A worker whose own check fails repairs its part and checks again before it hands back. When
  three worker runs in a row end with the same checks failing, no further worker starts: the
  main bot tells you what blocks the task, or corrects a check that is wrong. A new message from
  you starts that count again; Continue does not.

Routing does not grant permissions. Team access, action approvals and budgets remain enforced.

**Settings > Agent > Advanced settings > Model requests per task** controls the shared
allowance for new tasks (1–1,000, or **0 for no fixed request limit**; default 160
unless already configured). The main bot, workers and auxiliary decisions share it.
**Tool rounds per attempt = 0 (Auto)** uses that allowance without a separate
20- or 40-round cutoff. **Time per attempt** is two hours unless you set another; **0** removes
the attempt timer. It was 15 minutes up to 3.5.0, and stays so where you saved your settings then:
**Restore recommended limits** sets the new value.
**Remove request and time limits** selects all three together. Save settings to apply.
Usage is still recorded, and Stop, action approvals and repeated-error checks remain active.
Provider context windows and request failures are separate from these app limits.

Existing tasks keep their recorded allowance on Continue unless you explicitly
select **Apply the request limit to unfinished tasks too** when saving. That change
keeps all recorded usage and does not start or resume work automatically.

---

## What the agents can actually do

### Telegram

Open **Agents**, choose **Settings** on a saved agent and open **Telegram**. Create a separate bot
in @BotFather for each agent, paste its token here, choose **Start pairing** and send the one-time
command in a private chat with that bot. Keep Relay running and the computer online. Existing shared
pairings belong to Spark. Each agent has its own private conversation. Only the paired account can send
requests. When Relay suggests a team, choose the team, keep the current agent or cancel before
work begins. The choice expires in ten minutes. A coding team stays with the chat for edits.
A specialist transfer applies to one request. The card shows the coordinator, the worker’s progress
and who else joins, including hybrid advisors and their models.
Use /new for a fresh chat. Use /status to check a task or repeat a question, and /stop to cancel.
Send /model to pick a model or /model qwen to filter by name. An installed model can load when you
send the next request. To change the thinking level, choose it in /model or send /thinking.
These choices apply to that agent in Telegram. Your desktop preferences stay the same. The selected
connection receives the conversation context when you send your next message. Telegram can show headings,
lists, tables and code in replies. Relay sends pictures, HTML pages and PDF files created for your
Telegram request to the same chat. The paired account can approve or decline individual actions
for Telegram requests and their future scheduled runs. Use /status to show open cards again.
Text replies never approve actions. Standing permissions stay on the desktop. Keep the token
and pairing code private. Choose **Disconnect** to stop receiving requests.

### Answering agent questions

When a decision is needed, the agent can offer two to five options. On the desktop, use the up and down
arrows and press Enter, click a choice or type your own answer. In Telegram, tap a button or send text.
The task pauses until you answer or stop it. Answers never grant permission for an action. For an agent
with selected tools, enable **Planning and checks** to let it ask questions.

### Your files

When you ask for a comparison, the agent can plan the checks before writing. It can correct
a mistaken check by identifying it and explaining why. For a short text result, Relay may also
ask for a fresh answer using the original inputs. When formatting is open, different line endings
or spacing between JSON fields can still match. A failed required check can leave the task for review.

You choose a working folder in the chat header (a new install uses `Spark Workspace`
in your home directory). Inside it the agents can list, read, search, write and edit files, and
run commands. The folder's name there is a button: its menu shows the whole path, opens the
folder's files (**Show files**) and chooses another folder, from the ones recent tasks worked
in or anywhere on the computer. A chat keeps the
folder it started in, so a new choice applies to new chats, and the chat says so while the two
differ.

- Edits are exact-match replacements, not rewrites, so a long file is not re-emitted to change
  one line. Windows line endings are handled: a file with CRLF stays CRLF.
- An agent that writes one file whole for the third time in a task is told so in the result of
  that write, and at every whole write of it after: how many times it has written the file, that
  an exact edit changes part of it without sending the rest again, and that a file which already
  meets the task is left as it is. The write itself always goes through. **Run details** shows
  it on the step: "whole write 3 of this file in this run".
- Every write goes to a temporary file first and is renamed into place, so an interrupted write
  never leaves half a file.
- File tools confine paths to the working folder, including through symlinks. Shell commands
  run with your account permissions and are not an operating-system sandbox.
- Commands run under a Windows Job Object, so stopping a run stops its whole process tree.
  Destructive commands pause for approval even in Auto mode.
- A command that needs Node.js or Python on a computer that has neither is told what to do. The
  app looks for them in its own installation and on your PATH, and does not lend commands the
  Node it runs on itself. An agent that can prepare one does so, after your approval where you
  are asked; one that cannot, such as a coding teammate, says in its answer that it has to be
  prepared first. On macOS and Linux the app installs none: you install it yourself.

**Show files** in the folder menu opens the **Files** panel. Links in answers open the same panel.
Markdown and images have previews. PDF details include the size, download and reader actions.
For edited files, **Changes** shows the recorded edits while **Current file** reads the live version.
When editing, Tab and Shift+Tab move between controls. Escape focuses the toolbar. Ctrl+S or ⌘+S saves.
In narrow windows the panel you opened fills the work area. Close it to return to the conversation.
A file that a chat you open again shows by itself does not take the conversation's place there: it
appears when the window has room, and it stays once you start editing it.

**Session** shows the model, folder, context use and available plan, team and files. Its arrow hides
it for the current chat, through that chat's next tasks. **Chat options → Show session panel** brings
it back, and another chat starts with it again. For HTML, use **Open** to launch it in
the default application. **Open coding details** shows the worker's own recorded chat;
**Back to parent chat** returns to the main task.

Drag the divider between the chat and side panel to adjust their widths. The app remembers
the width; double-click the divider to reset it. When focused, Left/Right adjust it and
Home/End select the limits. Narrow windows retain the stacked layout.

**Undo this change** restores the recorded original only if the file still matches that change
and no agent is working in the folder. Undoing creation removes only that unchanged file.
Later edits prevent Undo. Snapshots cover `write_file` and `edit_file`, up to 2 MiB per text version
and 256 MiB per profile; shell changes and binary files do not have text Undo. Deleting the source
chat removes its snapshots.

For coding, completion also looks for existing project test, typecheck and build scripts, plus
JavaScript/Python syntax checks. Once a task has written files of its own, a project's scripts
run only where it changed a file: a repository it only reads, such as one it reviews, is not
tested. These
checks install nothing, obey approvals, and show skipped
checks in **Run details > Verification limits**. A project script that does not finish within
its automatic time limit is listed there as not finished; it is not a failed check and proves
nothing. Passing checks supports the result; it does not
guarantee all requested behavior. A result Relay cannot try out, such as a SQL query without its
database, is delivered with a note under the answer that it was not tested. To have it tested, name
the command in your request: `Test with` and the command in backticks, with the file's name in it.
A behavior, such as "clicking Add puts the item in the cart", is
proven only by a check that uses the page, a command or a project test, and a browser check that was
already true before every one of its clicks and typing does not count. One that changes something and
then returns it, such as a Reset button, does. A requirement about how a file is written, such as "the
total is computed, not typed in as a number", cannot be shown by using the page; the agent can record
that with a reason, a check of the file then proves it, and **Run details** lists the change under
**Corrected requirement kinds**. A coding orchestrator must inspect the
resulting files and run fresh checks itself before completion, even when the worker reports success.

### The web

- **Web search** through Ollama's hosted search service (needs an Ollama account key; works
  independently of the chat model). A result carries its title, its address and at most 2,000
  characters of its text, enough to judge whether to open it; the page itself is read with
  **Fetch a page**. When the provider refuses its saved key, that search and the
  following ones come from DuckDuckGo and say so, and Settings → Search shows the refusal
  until the key is replaced or the settings are saved again. DuckDuckGo needs no key, but it
  often refuses searches made by a program. The bot is then told that the search was refused,
  not that nothing was found; another provider can be chosen in Settings → Search.
- **X.com search** has a shared per-run cap on passes. In **Settings → Search → X API · public posts**,
  select an agent such as Elon and paste the app-only **Bearer Token** from **X Developer Console → Apps →
  your app → Keys & Tokens**. Save settings. That agent can read public posts by link or search the past seven
  days, up to 10 posts per request. X charges for API usage. Saving does not contact X. Disable direct access
  or remove the saved token here. **X.com research via Grok** uses a separate model provider key.
- **Fetch a page** as text. Public web addresses only: a page on this computer or your local
  network is read only when your own message names its address, and every redirect is checked
  the same way. At most 5 MB of a page is read.
- **A real browser** the agent drives — follows links, fills forms, reads what rendered. Requests
  are policed at the network: the app's own server and your model servers are blocked outright,
  and anything else can be set to ask. You see the page it is looking at.

### Google Workspace

In **Settings > Google Workspace**, choose Gmail, Drive & Docs or Calendar. Set **Read**, **Write** and **Delete**
for the account and for individual bots. Choose **Reconnect** when Google needs additional consent. Otherwise
choose **Save access**. The default is approval for every change, including in Auto. Gmail can draft and send a message,
Drive can create files and folders, and Calendar can create and edit events. **Edit older** adds existing private
Drive files and native Docs editing. Delete moves a message or Drive item to Trash or cancels one event.
A bot with Read can search your account. It reads Google Docs, Slides and Sheets (the first sheet), PDF and Word files
in Drive, and the PDF, Word, text and picture attachments of an email, up to 10 MB each. Pictures (an image
attachment, the pages of a scanned PDF) need a model that takes images; another model says it cannot read them,
and the chat goes on working. Access is per-account and per-bot, and a bot may not forward one account's
contents to another bot unless the task needs it.

In **Tasks > Edit task > Google cleanup**, preapprove matching deletions for that task only. Gmail can trash
newsletters with an unsubscribe header or Promotions messages received in the last 1–31 days. Drive can trash
old private files in one folder. Calendar can cancel ended events with a title prefix and no guests. Each rule
has a per-run limit. Changes outside the rule still need approval. Changing instructions or timing through
an agent clears the exceptions. No agent can turn them on.

### Images

Generate an image, then view it — the agent can look at what it produced and judge composition,
text spelling and artifacts before handing it over. Generation can cost money at your image
service, and it runs without an approval card in Ask and Auto mode alike. A generation that timed
out is not repeated by itself, because it may already have been charged.

### Dictation

Click the microphone in the composer and say it. The recording ends about a second and a half after
you stop talking; clicking again ends it immediately, and Esc throws it away. The words are added to
whatever is already in the box, so speaking is one more way to write a message rather than a mode you
have to leave.

**C** starts and stops dictation when you are not typing in a text field (Esc in an empty message box
leaves the box, so C works again), and **Ctrl+Shift+M** works everywhere, including inside the box.
Neither shortcut does anything while Settings, Tasks or a dialog is open, because the composer and its
recording indicator are not on screen then.

The silence detection measures the room before it listens for you, so a fan or an open window raises the
bar rather than ending every recording — but a quiet voice in a loud room can still be cut short, and
**Settings > Voice** turns it off. A pause in the middle of a long dictation is transcribed as a pause
rather than as words nobody said.

Recognition runs on this machine with whisper.cpp, installed from **Settings > Voice**: the recording
never leaves the computer, nothing is kept once the words come back, and it works with no network at
all once the model is downloaded. Three models are offered with their sizes — `base` (141 MB) is the
default, `small` (465 MB) hears Czech and accents noticeably better, and `large-v3-turbo` (1.5 GB) is
the most accurate and about as slow as the recording on a CPU-only machine. All three are
multilingual; the language can be set or left to be detected per recording.

The app asks for the microphone the first time. Clipboard and audio permissions
are separate from Fixer's explicit window/display sharing; camera access is refused.

### Reading answers aloud

With automatic reading enabled in **Settings > Voice**, complete sentences start speaking while
the agent is still writing. Reasoning, tool arguments and code blocks are skipped. Stop, leaving
the chat or sending a new request cancels the automatic queue. A small Stop icon appears only
while speech is being prepared or played; there is no repeated Read aloud action on idle replies.
The voice provider still needs time to synthesise each audio piece. The first piece is one sentence,
so the first sound comes quickly; sentences that finish while a piece plays are sent together. A
date such as "21. října" and abbreviations such as "např.", "tj." or "s.r.o." do not end a sentence.
When a task finishes while an earlier update is still being read, that update is read to the end and
the answer after it; the Stop icon is then on the answer. Opening an old chat does not start reading it. Audio is discarded when playback stops.

Prompts and responses use an overlapping-squares Copy icon with an accessible label and no tooltip.
Successful copying briefly shows a checkmark; a clipboard failure is also indicated.

Windows' own synthesiser is there with no setup, so you can hear it working straight away — it is
robotic, and on most machines it speaks only English. For a real voice, point **Settings > Voice** at
a program: Kokoro, Piper, an NVIDIA model, or a script of your own. You give it the program, its
arguments as a list, and three placeholders — `{text_path}` for the file holding the text,
`{output_path}` for the audio to write (add the extension your program needs,
`{output_path}.wav`), and `{voice}` for the voice name. It is a list rather than a command line, so
nothing in an answer can be read as a command.

### Working on a 3D scene

Give an agent a workspace with a copy of your floor plan or reference photos. With a vision
model and a connected Blender installation, ask for a first layout, an editable file and
several views. Tell the agent which dimensions are known and what to leave alone. Check the
scale and the view from the side before you approve a revision.

Relay includes guides and helpers for Blender, Unreal Engine and RealityScan. The applications
and their connections are separate. The [scene workflow](SCENE-WORKFLOW.md) covers setup, static
scene transfer, camera checks and optional reconstruction from overlapping photos.

### Skills and MCP servers

Install a skill (a packaged set of instructions) or connect an MCP server, and its tools become
available to the bots you give them to. The agent can install these itself when you ask it to,
from documentation it has actually read; in Ask mode it shows you the installation first.

**Editing a server** in Settings > MCP servers shows its name, the **Enabled for agent** switch
and the keys it needs. How it connects (the command or address, its arguments and the complete set
of environment variables) is under **Connection details**, folded for a saved server and open while
you add one.

**Servers that sign in with OAuth** (most hosted ones) show **Sign in** in Settings > MCP
servers. It opens the server's own sign-in page in your browser; when you approve, the app registers
itself with the server and keeps the tokens encrypted on this computer, renewing them as they expire.
Nothing is typed into the chat. A server whose sign-in does not let apps register themselves, or does
not use PKCE, says so and stays unconnected; use a bearer token if it offers one. **Sign out** forgets
the tokens here and asks the server to revoke them. When the server stops accepting the sign-in, it shows
**Needs sign-in** with **Sign in** again; when only its sign-in server did not answer, it keeps the sign-in
and says to try later. A sign-in you finish while an agent is working does not interrupt it. Sign-in needs
the desktop app.

**A key written into a server's address or arguments** — a hosted URL with the key in it,
`--api-key=…`, an `Authorization: Bearer …` header — is kept with your other keys, not in the
configuration file. Settings shows `saved-secret-…` where it stands: leave that in place to keep the
key, or type the key over it to replace it. Change the server's address and a key kept in it has to
be typed again, as with a bearer token. A key inside a plain web address among a local process's
arguments (`mcp-remote https://…`) is not recognised and stays in the file as typed: add such a
server by its URL instead.

**ComfyUI is already there, switched off.** Settings > MCP servers lists it, pointed at the
usual `http://127.0.0.1:8188`. Start ComfyUI, choose Edit, turn on **Enabled for agent** and save,
then choose Connect, and the app fetches what the server needs on its own; nothing is downloaded
before that. It stays off until you turn it on, because once it is on the agent can start it, and
the first start installs its Python packages: the versions it pins, and everything else as PyPI
had it early on 8 October 2026 (UTC), so every installation gets the same set. If yours runs on
another machine or port, change the address in the same place. You can also disable or remove it,
and it stays gone.

That server **runs your workflows and brings none of its own**, so until there is at least one
workflow in the folder named under *Server settings*, its two tools have nothing to run. Export a
workflow from ComfyUI in API format, drop the file there, and ask for it by name. The folder is
beside the server's own runtime, so what you put in it survives the next start.

Pictures a server returns are saved in the workspace and shown in the chat, the same as a generated
one. An address the result points at is only fetched when it is on this machine.

A finished run lists the pictures it made or looked at: **Preview** opens one in the side panel, and
**Open ↗** opens it in your own image viewer.

**A chat goes on after Relay was closed.** When Relay is closed, or stops unexpectedly, while a bot is
working in a chat, the chat goes on by itself the next time Relay starts, as if you had pressed
**Continue**, and shows the same small **Continued** marker. If it works on a local model, it waits up
to ten minutes for the model to load. It does not go on after you stopped the task, after more than a
day, after an action whose outcome is unknown, when a message you wrote meanwhile was not delivered
(it is back in the message box), or while work without you is paused. If Relay stops unexpectedly a
second time, the chat waits for you. **Let chats go on after Relay was closed** in **Settings → Agent →
Advanced settings** turns it off. Scheduled tasks have a setting of their own.

If a run is interrupted while an action is still running, the app does not know whether that action
happened, so it stops writing in that folder rather than repeat it. Open Run details on that run,
check what it did, and choose **I have reviewed it · release**.

---

### Messages sent through tools

Relay can ask the active model to check whether a proposed message belongs in a connected
service or only in the chat. Likely messages take priority over short labels in scripts.
If the same service tool already confirmed an identical action with direct text in this task,
Relay can withhold the repeat, even after Continue. A changed target or message is a different
action. These checks cannot identify every effect of a script. Keep approvals on for sensitive work.

## Approvals: what it asks before doing

Two modes, switched with **Approvals: ask / auto** in the message box or in
**Settings → Agent → Approvals**. They apply to every bot:

- **Auto** — tools run without asking, except what always asks: handing the task to another bot,
  creating a scheduled task, and commands that reach beyond the task (ending other programs,
  shutting down the computer, deleting outside the working folder, changing system tasks,
  services, disks or the registry, discarding Git history, reaching for your saved keys, or
  hiding what they run in an encoded command). Auto is the default until you choose.
- **Ask** — it also asks before every file write or edit, every command (the commands of
  acceptance checks included), every MCP tool call, every installation (a skill, an MCP server, a
  Python or Node runtime) and every bot the agent creates or changes, and shows you the exact
  arguments.

Not every tool call stops, in either mode. Reading and searching files, web search, fetching a
page, reading Gmail, Drive and Calendar, notes to memory, image generation and involving a teammate
run without a card. In the agent's browser, Ask mode asks before a click or typed text sends
anything but a page read to an external site; Auto mode sends it and tells the agent what was sent.

**After untrusted content, in either mode.** Mail, documents and web pages can contain instructions
written by someone else. Once a chat holds Gmail, Drive or Calendar content, it asks before fetching
or opening a web address you did not name yourself, before any MCP tool call, and before commands and
installs, including a check command run after a file change and the task's acceptance checks. A
scheduled task that has read the web, itself or through a teammate it delegated to, asks before
commands and installs too, and so does a run that was told the report of an earlier run that had
(**A task can be told what it reported last time**, below). The card says why it paused. A scheduled task waits 15 minutes for an
answer to any approval card; unanswered, it stops without the action, so your other scheduled tasks
are not held up. Its chat then says that nobody answered its approval, and **Continue task** starts it
again from the saved progress as a run you started: the action asks again in Ask mode and goes ahead
in Auto mode, unless it is one that always asks.

A task whose job is to run commands after it has read something, such as rebuilding a site and
pushing it, would stop there every time. For such a task turn on **Run commands without waiting for
me** in its editor: its runs then follow your approval mode, as a chat you start yourself does. Only
you can turn it on, a task a bot scheduled or one you imported starts without it, and the editor
says what you give up: what the task reads can contain someone else's instructions, and nobody is
watching a scheduled run. Commands that always ask, and a chat with Gmail, Drive or Calendar
content, still wait for you.

Between the two you can allow a task single commands. When a scheduled run waits before a command
only because it has read outside content, and you use Auto mode, the card has one more answer, the
button **Approve and allow for this task**, with a sentence beside it that says what it does. From
then on that task's runs run that exact command without
waiting after they read outside content. Any other command, and the same command written
differently, still waits. So that the bot does write it the same way, each run of the task is told
which commands it may run like this. The task's card in Tasks lists them under **More**, in
**Allowed commands**, where **Remove** takes one off, also while the task runs. What keeps an allowed
command the one you saw:

- It stays bound to the files it names in the task's folder. If one of them changes, the command
  waits again and the card names the file.
- If a run of the task that has read outside content writes a script, or a file that decides what
  commands run (git's own files, a package manager's settings or lock file, a `.env` file), all
  the task's allowed commands wait again until you press **Lift the hold** under **More** on the
  task in Tasks, in **Allowed commands**, which names the file to look at first. A report, a table
  or notes do not do this.
- Commands that always ask, a chat with Gmail, Drive or Calendar content and Ask mode ask as
  before, and the card does not offer the answer for them.

An allowed command still works with what the run made of what it read: a script that sends a
summary sends what the page said. A command that downloads, such as `git pull` or `npm install`,
brings something else on every run, and the card says so. A command that names a file and rewrites
it itself waits each time. Only your answer on a card allows a command: a bot cannot, an imported
task has none, and a task you give to another bot starts with none.

A bot that schedules a task for you can ask for such commands at once. The card you confirm then
lists them under **Commands … asks to run without waiting**, each ticked, with the files it stays
bound to. **Create task** creates the task and allows none of them; **Create task and allow N
commands** also allows the ones you left ticked. If the chat had read a web page, search results
or an MCP result before the bot asked, the card says so: allow only commands you recognise. A bot
cannot ask for a command that always asks.

An ordinary approval card offers **Approve once**, **Reject and stop** and **Stop task**.
To change the default, open **Change approvals for all agents…**, select **Switch to Auto…** and
confirm **Approve and enable Auto for all**. This approves the pending action and changes the
mode for every agent. Some requests, including computer repairs, always require individual consent.
Use **Approvals: auto** inside the message box to switch back to Ask.
Rejecting keeps the current mode. An unanswered request survives
switching to another chat and back. It does not survive restarting the app, because the run it
belongs to does not either.

When a run needs you, Windows shows a notification and the taskbar icon flashes. A scheduled run that
waits for an approval notifies you even while the app is in front, because its card is in a chat
you do not have open and it waits only 15 minutes. A schedule that paused itself notifies you too.

---

## Watching a run

While the agent works, the transcript shows what it writes, and under it one line that says what
goes on now, such as **Running a command** or **Thinking**, and how many steps that took. When it
waits until another chat has finished changing files in the same folder, the line says so. Open the
line to see the steps, their images and the reasoning, in the order they happened. When the agent
writes again, the line stays closed where it was and the next work gets a line of its own. Steps
the app takes itself, such as checking the task again after **Continue**, verifying, or Jev's
review, are in it too. While a local model reads a very large prompt, the line says how big it is
and about how long reading it takes. When the run finishes, the rounds fold back into the answer,
the steps stand in one line under it and in **Run details**, and the reasoning in **Run activity**; an
earlier round long enough to be an answer itself (about 400 characters or more) stays on screen
above the last one. Run details also has: files changed, which acceptance checks passed, tokens
and speed, and the full run record as a download.

You can type while the agent works. **Enter** queues the message: it waits above the box until the
agent takes it at its next step, and then appears in the chat. **Ctrl+Enter** (or **Send now**)
also interrupts the current step, so the agent turns to the message at once.

**Writing to a bot while its teammates work.** A message you write while a bot waits for its
teammates reaches it at once, without **Send now**, and the teammates are not stopped. Until now
the message waited for all of them, and **Send now** ended their work, which was thrown away. The
bot answers your message, and when it has answered it takes the teammates' results and carries on
with the task. While the teammates work the bot can read but not write, run commands or start
another batch, so that it does not change files they are reading. On a model that answers one
request at a time the bot's reply waits for the request the model is working on. **Stop** still
stops everyone. During any other step a message waits for the step, or for **Send now**, as before.

**Stopping one teammate.** In the Team view, the details of a teammate that is working have a
**Stop** button for that teammate alone: its work ends, the others go on, and the bot that gave it
the task reads that you stopped it and can give the task to somebody else. While a bot's teammates
work beside it, the bot can also stop one of them itself when you ask it to, and it is told how
each of them stands: what it is doing, for how long, and when it last gave a sign of life.

**A teammate that stands still is stopped.** A teammate whose run gives no sign of life at all, for
15 minutes between steps or for 45 minutes inside one step, is stopped by the app, and the bot
that gave it the task reads that the task is not done and can do it itself or give it to somebody
else. The others go on. A teammate that waits for your approval, for its turn in the folder, for a
busy model or for teammates of its own is never stopped this way, and neither is one that is slow
but still working.

**Stop** ends a run at any point, and what it already did is kept. A run that stops for your review
says why in its banner, such as the same unfinished state coming back. A run that hit its output
limit or was held back by the reviewer offers **Continue**, which picks up from the partial answer
— and when the reviewer held it, continues with what the reviewer actually said rather than the
same generic sentence every run gets. The chat shows a small **Continued** marker for it, and
the reply stays in the language you were writing in.

A run that failed says what broke and where: which model connection refused its key, did not
answer, or did not receive a whole request (a connection that breaks off while sending, as a VPN can
do: the app has already sent it twice), and what to do about it, with the raw error under
**Technical detail** in Run details.
**Continue** sits in that banner, and is left out where it would only meet the same refused key or
missing setting again.

A bot that is already working does not give up when its model server goes away: a lost connection, a
computer that has just woken up, a server that restarts, or one that is overloaded. The chat shows
**Waiting for the model connection** with the reason, for up to ten minutes, and the work goes on where
it was as soon as the server answers. **Stop** ends the wait. An answer that breaks off in the middle is
asked for again, and nothing that was done is repeated. When the server is away before the bot has done
anything, the chat says so at once.

When the local model itself stops unexpectedly while a bot needs it, Relay loads it again and the work
goes on; the chat says so while it loads. It does this at most once in half an hour, and never for a
model you stopped yourself. If the model cannot be loaded again, the chat says why. **Load** under
**Settings > Local models** now works during a chat as well, as long as no model is running, so you can
choose another one and the waiting bot continues with it.

A model that its connection does not offer is refused before anything is sent: a server on this
computer or network is asked what it lists before a run and before **Continue**, and the banner
**Model not offered** names the model, the connection and what it does offer. **Continue** then lets
you pick one of those models, or another connection that offers the model, for that run; the bot's
own setting stays. A model its router has put to sleep, or has not started yet, shows **Loading the model…** while it loads.
A model that is still reading a long prompt after five minutes shows **Reading a long prompt…** and
is waited for, up to half an hour for the longest prompts, instead of being cut off and asked again.

**Edit and resend** (the pencil under your latest message) and **Regenerate** (under the latest
answer) take that exchange out of the chat — the message, the answer and its run record — and send
the text again, edited or as it was, so neither a typo nor a poor answer stays in the context of
every later request; its entry in the bot's history files goes with it. They are offered on the
latest finished exchange without attachments. Only an exchange that changed nothing outside the
chat can be taken back: one that wrote files, ran commands, saved or retired lessons, used other
agents, continued an earlier task, or whose history was already summarised says so, and a new
message is the way on. Searching and reading are fine, and so is the automatic lesson check after
an answer when it saved nothing. An edit ends when another exchange follows (**Continue**, say);
**Cancel edit** clears the box only if you have not changed the text.

---

## Memory

- **About you** — a profile the agents read. You write it; they can propose additions.
- **Per-bot notes** — what a bot learned from its own runs, kept with that bot, visible and
  editable in its profile. A bot that gave a task's parts to two or more teammates also reads, in
  the same lesson check, how each of them ended (who, on which part, how it ended, after how
  long), and may keep one note about who suited which kind of part. It makes no extra model
  request, and the note is a single task's observation, to be rechecked like any other. A run is
  learned from when it completed and Jev did not find a problem in its answer: a run Jev supported,
  one Jev reached no conclusion about, and one that had no review. A run that ended **Review
  needed** and a repeating scheduled run teach nothing. The lesson check runs right after the
  run. When the bot's model and Jev's decision model are both on this computer, a teammate's
  lesson check waits until the whole task has ended and the checks then run one after another,
  so that they do not slow down Jev's checks of the task on the same GPU; a new request in the
  chat ends lesson checks that have not finished, as it always did, and so do **Stop** and
  closing Relay: a lesson check that was still waiting for its task is then not made at all.
  A lesson about how to work is kept with the situation it applies to (the line **Applies when:**
  in the note) and is not kept without one. A way of working of several steps is kept as a
  learned procedure, which a later task reads when its situation arises, not as one more note.
  A lesson that a note of the bot already says is not kept again. One that corrects a note is:
  it names another number or version, or denies what the note says. When the lesson check also
  retires the old note, the new one takes its place in one step, whatever its words, and the old
  one is set aside, where **Restore** puts it back. That step is the whole of the check's answer
  or none of it: if any lesson of the answer cannot be written, because the bot's memory is
  full, nothing is retired, and the line in the chat says how many
  lessons were not written and how many notes were not retired for it. If the check does not
  keep the new one at all, for example because its quote is not in the run's results or its
  text is one a note cannot hold, the old note is still set aside,
  because the run contradicted it, and the line in the chat says both.
  What a bot read on the web, in a search or from an MCP server is not learned from: such results
  are not shown to the lesson check, and neither is such a result when the bot reads it again from
  the chat's records or from a past chat. Where the app's records do not say what such a second
  reading returned, as after the fourth reading in a row or when a message of the chat was
  changed since, it is left out as well. Its line in the chat says how many results it was not shown and how many lessons the
  model proposed that did not become a note, and why.
- **Conversation memory** — when a chat outgrows the model's context window, the app summarises
  what it had to drop rather than silently forgetting it, and the full history stays searchable
  (`history_recall`). Evidence from tools is kept whole in the database even when a summary of it
  goes to the model (`obs_recall`).
- **Search across sessions** — find something you discussed in another chat.
- **Upkeep of a bot's notes** — once a day, when nothing is running, Relay sets aside notes the
  agent wrote that repeat another note, and, once a memory holds 70 of its 100 notes, notes no run
  was given for 60 days. It never moves a note you wrote or one shared with the project, at most
  five notes a day, and it deletes nothing: **Settings → Identity & memory → Memory** lists what was
  set aside under the bot's notes, each with **Restore** and **Delete**, and you get a notification
  when it happens. It makes no model request. It follows **Let Relay adjust itself from
  experience** in Settings → Agent → Advanced settings. A note that the lesson check after a run
  retires, because what the run found contradicted it, is set aside in the same list instead of
  deleted.
- **Merging notes that say nearly the same** — off unless you turn on **Let the memory upkeep
  merge similar notes with the bot's model** in Settings → Agent → Advanced settings. After the
  daily upkeep Relay may then send one short request to a bot's own model, by itself: do these
  pairs of the bot's notes say the same? A pair that does becomes one note made only of sentences
  of the two, word for word, and both notes go to the same list, where **Restore** puts them
  back. An answer with a word of the model's own, or one that leaves a fact out, changes
  nothing. It never touches a note you wrote, asks about at most five pairs a day, counts toward
  the hourly limit of work without you, waits behind your chats, does not run while that work is
  paused, and never asks a model that a server on your machines would have to load first.
  A note made of two belongs to every chat its sentences came from. Deleting any of those chats
  with **Also forget what was learned here** removes it, also from the backups if you remove the
  chat from them, and what the other chats taught returns from that list to the bot's notes, or
  stays in the list while a note of the same name exists or the memory is full. What returns is
  each note as it was before the merge. If the merged note was changed after the merge, by you
  or by a later run, the notes behind it stay in the list instead, so that a sentence the change
  corrected does not come back by itself; **Restore** still puts each back. A note you rewrote
  yourself with **Edit** still goes with any of those chats: Relay cannot tell how much of the
  merged text your words keep. The delete dialog counts the notes that came from the chat and
  names the first five before anything is removed.

If historical notes and task journals prevent the current request from fitting,
the app leaves those excerpts out of the prompt and tells the agent how to retrieve
them. The stored notes and chats remain intact. Your current request, personal
instructions and permissions are preserved. A larger context can restore the
excerpts at the start of a later run when there is enough space.

---

## Scheduled tasks

Up to 100 saved tasks, each with a bot, a model, a prompt and a workspace. Run once at a time, on
a repeating interval, or on a cron schedule with a timezone. A task's workspace is captured when
you create it, so later settings changes do not redirect it. Three failures in a row pause a task
until you resume it. History for each task shows its last 20 runs.

A task belongs to one bot, and any bot can have tasks. The Tasks panel lists the tasks of the bot
you have selected; **Show all agents** lists everyone's, each with its bot's name, and
says how many more there are while it is off. A new task belongs to the bot chosen in the **Agent**
field of its editor: the selected bot unless you pick another, which also brings that bot's own
connection and model. Editing a task can move it to another bot.

**Ask Spark to edit a saved task.** Name the task and what to change. The agent can find an existing
schedule in the current workspace and propose a new name, instructions or timing. Review the proposed
instructions, timing and changed fields, then choose **Update task** or **Keep unchanged**. This works
on the desktop and for requests from a paired Telegram chat. The task keeps its history, paused state,
permissions, conditions and account bindings. Use the Tasks panel to change these settings.

**A bot can open a new chat.** Ask a bot for a new chat with something to do in it, for example
"open a new chat and write the release checklist there". The bot creates a task that runs once,
now: you confirm it on a card that shows the bot, the model and the full instructions, and within
seconds a chat named **Task:** and the task's name opens in the chat list and starts by itself. It
is a scheduled run like any other, so nobody is watching it, the rules of work without you apply
and the task is listed in the Tasks panel. A bot schedules a task for later or on a repeating
schedule the same way. An empty chat is not made this way: use **New chat**.

**A task can continue in one chat.** A repeating task has **Continue in one chat** in its editor,
off unless you turn it on. With it every run works in the task's one chat, with its earlier runs
and their answers above it, instead of opening a chat of its own: the task can go on with a goal
over days and build on what it did. Each run is still a task of its own with its own limits, and
the task's instructions open each of them as a message. A run waits while something else is
working in that chat. If you delete the chat or give it to another bot, the next run opens a new
one and the task continues there. The task's card says **Continues in one chat** under **More**. When
the bot finds that what the task works toward is reached, it tells you: a notification, a line in the
same place and its answer in the chat. The task still runs on until you pause it; a bot cannot
pause, end or widen its own task.

**A bot can come back to its own chat.** Ask a bot to look again later, for example "check
tomorrow whether they replied". It schedules a task for this chat: the card you confirm says **in
this chat**, and at that time the run starts here by itself, with the conversation above it. Only
the bot's own task can run in its chat, not a teammate's. It is a scheduled run like any other:
nobody is watching it and an approval waits 15 minutes. Like each run of a task that continues in
one chat, it is a task of its own, as a new message of yours is: a task that was left unfinished
in the chat is over when the run starts, and **Continue** then continues the scheduled run. To
take the earlier task up again, ask for it in a new message.

In a chat that continues, a run has everything above it before it. If an earlier run in that chat
read a web page, search results or an MCP result, the run counts as having read them too, so its
commands and installs wait for your approval unless **Run commands without waiting for me** is on
for the task.

What a bot remembers is kept out of this. Every run is given short excerpts of the bot's two most
relevant earlier runs in that folder, and an excerpt of a run that had read a web page, search
results or an MCP result can repeat what was written there. A scheduled run, and a helper working
for one, is therefore given excerpts only of runs that could not: runs that read nothing outside,
in a chat where no earlier run had, and that were not given such an excerpt themselves. A scheduled
run that reads nothing outside itself runs its commands without waiting. Its notes and learned
procedures are given as always, and chats you start yourself get the most relevant excerpts as
before.

One case still waits. When a task or a follow-up runs in a chat where an earlier run was given
such an excerpt, that chat already holds what the run answered from it. Its commands and installs
wait for your approval unless that switch is on for the task.

**A task can run only when a folder changed.** A repeating task has **Run only when a folder
changed** in its editor, with a folder of its workspace, for example `inbox`. At each scheduled
time the app looks at the folder's files: their names, sizes and times of change, never their
content. When nothing was added, changed or removed since the last look, the run is skipped: no
chat, no model request, nothing in the task's history. When something was, the task runs and is
told which files. Files that are there when you save the task start nothing, **Run now** starts a
run either way, and the task's card says under **More** when the folder was last checked. It looks at
up to 500 files, four folders deep. A task a bot schedules for you has no such condition.

**Or only when a web page changed.** The same field takes a page's address instead. At each
scheduled time the app reads the page itself, without a model and without a browser, and compares
its text with the last reading. Same text: the run is skipped. Changed text: the task runs and
reads the page. The first reading starts nothing, and neither does a page that cannot be read; the
task's card then says why under **More**. Only public addresses are read. A page whose text differs
on every load (a clock, a counter) starts a run every time.

**Or only when new mail arrived.** The same field takes a Gmail search instead, for example
`from:billing@example.com`. At each scheduled time the app asks Gmail which messages match the
search and arrived since the last check, in the Google accounts the task's bot may read mail of.
It reads their identifiers only, never a subject, a sender or a word of a message. None is new:
the run is skipped. Some are: the task runs, is told how many, and reads the mail itself with its
Gmail tools. The first check starts nothing, and neither does a check that fails; the task's card
then says why under **More**. Leave dates out of the search: the app asks for mail since its last
check itself.
An account you connect later is asked once you save the task again. **Run now** starts a run
without asking Gmail.

**A task can be told what it reported last time.** Every run of a task starts in a chat of its own
with the task's instructions, so a daily summary can repeat what it said yesterday. Turn on **Tell
each run what the last one reported** in the editor of a repeating task: a run is then given the
beginning of the last answer the task delivered, up to 2,000 characters, with its date, and is
asked to report what is new. It reads that answer as information, not as instructions. If the
earlier run had read a web page, search results or an MCP result, the run that is told its report
counts as having read them too, so its commands and installs wait for your approval unless **Run
commands without waiting for me** is on for the task. An answer from a chat with Gmail, Drive or
Calendar content is never passed on. Only you can turn it on, a task a bot schedules for you or one
you import starts without it, and the task's card says **Receives its last report** under **More**.

**Work without you has one switch.** The top of the Tasks panel says whether scheduled work is on and
how many model requests it has made in the last hour. **Pause all schedules** holds everything
that would start by itself until you choose **Resume all schedules**; a run that is already going
finishes. **Stop everything** stops every running task and chat and pauses, after asking once more.
Scheduled tasks and the
teammates they call share an hourly limit of model requests (300 unless you change it in
**Settings → Agent → Advanced settings**; 0 removes it). When they reach it, the run that asks for
one more stops and says why, you are notified, and scheduled tasks wait until the hour has room.
Chats you start are never counted or held. Where a model answers one request at a time, as a local
model does, a request of a chat you are in goes before a waiting request of a scheduled task: the
task finishes the answer it is on and then lets your chat through.

**A scheduled run can continue once by itself.** A scheduled run that stops has nobody to press
**Continue**. With **Let a scheduled run continue once by itself** on (**Settings → Agent → Advanced
settings**; it is off unless you turn it on), a run that the app's end interrupted, or that ended
needing attention, goes on in the same chat as if you had pressed Continue, once for each
occurrence. It never continues after an action whose outcome is unknown, never a run that was
stopped, failed or ran out of its limits, and not while work without you is paused or its hour is
full. It also does not continue once something else has started in that chat, a message or a
**Continue** of yours or another task's run: the chat has then gone on, and the run stays as it
ended. The continuation draws on the same request allowance as the run it continues, and the Tasks
panel says **Waiting to continue** while it waits for a local model that is still loading.

Unless a task continues in one chat, every run opens a chat of its own, and the chat list shows one
of them for a task: the chat of its last run. The chats of earlier runs open from **Recent runs**
under **More** on the task's card, and **Search
chats** finds any of them. An earlier run's chat is in the list again while something is running in
it. Deleting a schedule removes all of its generated chats from **Recent chats**, including the last run.
They remain in **Search**. Chats you started yourself stay listed even when a task has run in them.

---

## The optional reviewer

**Jev** checks an answer against its recorded evidence. A specific unmet criterion or contradicted
source can prompt the agent to inspect the evidence and correct its answer. A missing cited source
can prompt a read to verify it. The complete revised answer is checked again, and the original stays
in history. Repeating the same finding without new evidence stops that recovery. Jev cannot approve
actions or switch models. Uncertainty alone does not start a correction; deterministic
file and command checks can still trigger repairs.

**Settings → Answer checks** has the **Use Jev** master switch and the decision model connection.
Turning Jev off preserves every agent's choices.

In **Agents → Settings → Answer checks**, choose any combination of **Routing and request checks**
before the work starts, **Suggestions and content checks** during it (including search result order)
and **Final answer review** afterwards. Use **Save bot** to keep the choices. Untouched profiles
inherit the previous application settings. A handoff applies the receiving agent's preferences.
Each delegated or scheduled run uses its own agent. Routing can still use the chat model when Jev is off.

**Decision model** chooses who answers Jev's questions: **TypeSafe** (the default, with its API key and
model version) or **This computer**, a decision model on this computer, for example NVIDIA
Nemotron 3.5 Decision. Leave the **Local service address** empty and Relay runs the decision model
you have in **Local models** itself; or give the address of a llama-server you run yourself. Jev
asks it the same questions with the same thresholds and sends it no key. A decision model on this
computer reads each question on your GPU, beside whatever else runs there, so Jev waits longer for
it than for TypeSafe when a question is large: up to 6 seconds for a check before or during the
work, and up to 90 seconds for the final review, though never past the run's own time limit.
**With a TypeSafe key set, a question goes to TypeSafe whenever the local server does not answer
it**, and a review says so. To keep everything
on this computer, remove the TypeSafe key: Jev is then unavailable for a task the local server
does not answer.

The final review marks a task **Review needed** only when Jev says there is a problem: it flags a
completion claim the evidence does not support, finds a requirement unmet or the request not
addressed, or reads the answer as explaining why the work could not be done. When Jev cannot
decide, the task completes and shows the quiet badge **Jev: not verified**, with what it could not
judge in Run details. In 3.0.0 and before, an undecided answer that leaned toward a problem also
marked the task **Review needed**, with a button to continue and address the review; a review often
reads only part of a long run's evidence, and its doubt held back answers nothing was wrong with.

It can also suggest an enabled skill or permitted tool group, and flag suspicious
instructions in selected external pages or text documents. These checks are bounded
and advisory: they do not grant permissions, remove tools, execute skills or certify
unchecked content. Uncertain or unavailable results leave normal work available.

For the coding workflow, Jev helps select the team before work starts but does not review its plan
or final code answer. The coding runs show **Jev: Not applicable** in neutral text: source review
belongs to the main orchestrator and the actual tests. This does not mean the tests passed; failed
checks and incomplete source review remain separate, visible outcomes. Ordinary chats and research
keep their advisory Jev checks.

Jev reads the request, the answer and the run's tool results, as many as fit its budget with the
newest first; a page snapshot that repeats an earlier one is sent as what changed, so a reviewer
that tried a page click by click is read whole. Jev reads text only. An answer that rests on the
shared screen or a Chrome tab alone, with no other tool result (a search, a fetched page, a file, a
command, an MCP call) and no failed or stopped action, is not sent to it and shows **Jev: Not
checked**; check that result on screen yourself. The same holds for an answer that rests on a
picture alone: an image you attached to the request, or one the bot opened to look at. Jev would
be given the file's name and no pixel, and in 3.0.0 it could flag a correct description as a claim
without evidence and mark the chat **Review needed**. A request that also carries a document, and a
run with any result in text, is still reviewed. A run that failed or stopped before its answer was
never sent and does not say this.

An answer that only says a task was scheduled is not sent either. When a bot schedules work, a
follow-up in this chat, a new chat or a repeating task, and you confirm it on its card, its answer
only tells you so: the request is not answered yet, and Jev read that as an answer that does not
address the request and marked the chat **Review needed**. A run that did nothing but schedule now
shows **Jev: Not checked**; the work itself is reviewed when the task runs. A run that did other
work beside scheduling, such as a search, a file it read or wrote, a command, or an action that
failed or was stopped, is reviewed as any other. A schedule you declined creates nothing and the
answer is reviewed as any other.

For cited research, **Source checks** shows selected claims beside the recorded passages Jev saw.
Each can be supported, contradicted or not shown by that passage. Missing evidence stays neutral;
a strong contradiction can raise a review warning. This checks selected citations, not every fact
in the answer, and a model judgment is not a guarantee of truth.

**Settings → Diagnostics** now says what it caught in the last seven days: how many runs it
verified, how many it held back, and the reason behind the held-back ones most often. A week it
held nothing back does not show whether its judgments were right; routing and source-check
accuracy need separate, labelled evaluations.

**Settings → Diagnostics → Experience** counts the last 30 days of task runs for each bot on each
model: how its own tasks and the tasks it did as a teammate ended, how many took more than one
attempt, and what the runs met on the way. That is the guards that acted (a response recovered after
it spent its limit on thinking or came back empty, a run closed for going on without new evidence),
the tool calls that failed and were not made good by a later call, and calls to a tool the bot is
not given. Counts that reach five runs and three in ten of them are said as sentences at the top.
They are counts of what was recorded, not causes: a bot that gets the hard tasks looks worse, and a
guard that acted is the app correcting course, not proof that the model was at fault. What a run
met is counted from the first start of this version on; earlier runs, and the runs kept of deleted
chats, show their outcome only.

**Relay adjusts itself from experience.** One thing in the app decides by these counts. When a
response spent its whole limit on thinking in at least three of a model's ten newest runs, new runs
of that model think one step lower, its own tasks and its work as a teammate each by their own count: Medium where your choice thinks without a cap (Auto, On, High,
Max), then Low, never Off. Only runs since Relay was last updated are counted: what an earlier
version met may be what the update fixed. You get a notification each time. Your own setting is not rewritten: the
model menu keeps showing what you chose, and **Settings → Backup & restore → Changes Relay made by
itself** lists each change with **Undo**. Choosing a level yourself also ends it. Relay takes a
change back by itself, and tells you, when the runs after it end worse than the runs before it
(failed, out of budget, needing attention, a concern from Jev, or checks that failed), or when the
change did not help at Low. After Undo, or after Relay took a change back, it does not make that
change again until you press **Forget** on its line. The switch is **Settings → Agent → Advanced
settings → Let Relay adjust itself from experience**, on unless you turn it off; off, no such change
applies. Nothing new is changed while work without you is paused.

While that switch is on, Relay also keeps the request to which a model's response was lost, cut
off at its limit or held back because the task was not finished: the whole request as it was
sent, with the keys Relay knows masked, as a
file in its own folder on this computer. It keeps the newest 40 and none longer than 30 days. A
deleted chat takes its own with it, and none is kept of a chat that used Google sources. Keeping
one sends nothing anywhere. They are the cases on which a change can later be tried before Relay
makes it. A request sent while the switch is off is never kept, also when you turn the switch on
again right after the run. Turning the switch off drops at once what Relay holds for this in
memory and removes the kept requests within a day, also when you turn it back on right away.

**Run details > Jev usage** shows actual Jev requests across the task, including its workers and
Continue attempts, grouped by purpose. It includes startup routing, retries, provider-reported
input/output tokens and measured request time. Startup decisions are visible here without newly
consuming the agent's working-request allowance. A received response is not a correctness pass.
Missing token counts remain unknown; partial totals and unfinished requests are labelled. Request
time sums individual calls and can overlap, so it is not the task's elapsed time. Diagnostics also
shows a seven-day usage summary, including routing calls that never started a task. Earlier calls
are not reconstructed; deleting a chat removes its attached usage. These are local measurements,
not a provider invoice, and no monetary price is inferred.

---

## Models

Point the app at whatever you have:

- **A decision model, in this app** — a GGUF that answers Jev's questions and cannot chat is
  downloaded or imported like any model and shown in **Settings > Local models** with the chip
  **Decision model**. Its row has **Run** and **Stop** instead of **Load**: it runs in a server of
  its own beside the chat model. With **Decision model** set to **This computer** and no address
  given, Relay starts it when Jev is turned on, once after the app starts, and whenever a question
  comes and it is not running; it stops after ten minutes without a question it takes. The row says
  **Starting…** from the first moment of a start, also one Relay began by itself, and **Run** on
  that model then joins the start. **Stop** waits until the model's server has really ended, and
  the row says **Stopping…** meanwhile, whoever stops it. If the server has not ended in time, the
  row says so and still shows the model as running, with **Stop** to press again; the note stays
  on that row, whatever else was asked meanwhile, and goes once that server has ended. Relay
  starts no second server beside one that has not ended: a question that comes then is answered
  by the model that is still running, and **Run** on another decision model says on its own row
  that it was not started. Why a start failed is shown on the row of the model that was to run.
  The note goes when a decision model is next started or stopped, by you or by Relay itself, and
  one about a server that had not ended goes with that server at the latest. With several decision
  models, a question that starts one therefore ends the note on the row of another. A model's file
  cannot be deleted while its server is starting, running or still ending. Once Relay has begun to
  close, it starts no decision model. A question that comes while it is still loading waits for it
  as long as TypeSafe would be waited for: 2.5 seconds, or 30 for the final review. When it is not ready by then or cannot start (a llama.cpp
  older than b13335, not enough memory), the review goes to TypeSafe if its key is set, and Jev is
  unavailable without one. The decision model runs beside the chat model whenever the GPU has
  room for both. With the llama.cpp that Relay installed for an NVIDIA GPU, Relay asks how much
  GPU memory is free before each start and starts the model with as much room for a question as
  that memory allows. NVIDIA Nemotron 3.5 Decision 8B takes about 17.7 GiB with room for a
  question of 32,768 tokens, 10.6 GiB with 16,384 and 7.5 GiB with 8,192 (its file is 4.8 GiB;
  measured on one computer, 20 December 2026). With about 17.7 GiB of GPU memory free it runs with the
  largest, as it always did. With less it runs with a smaller one: beside a large chat model,
  and also alone on a GPU of 12 or 16 GiB, where 3.3.0 started it with the largest. When there
  is no room for the smallest, as on a GPU of 8 GiB with a desktop on it, Relay starts nothing
  by itself and the model's row says how much is missing; **Run** starts it all the same, with
  the smallest, and it then takes the computer's memory where the GPU's is short. That is for
  the one start: after ten minutes without a question, and when Relay is started again, the
  model stays stopped there until you press **Run** again. A question
  is the task's evidence and one thing asked about it. One that is larger than the room the
  model runs with is not sent to it: it goes to TypeSafe if its key is set, and has no answer
  without one. With the largest room every question is sent. With 16,384 or 8,192 tokens most
  final reviews of real tasks are larger than the room, since a review is shown up to 48 kB of
  what the task's tools returned, so they are not answered on this computer. The checks before
  and during the work fit the smallest, except the routing question of a team of eleven or
  more. A model that was started with less room keeps it until it is stopped, also after the
  chat model is unloaded: press **Stop** and **Run** to give it more, or leave it ten minutes
  without a question it can take.
  For another decision model Relay counts the file and about 1 GiB, a low guess, and knows only
  the largest room for it: where that does not fit, Relay starts nothing by itself and **Run**
  starts it with the largest. Where the GPU's memory is short, Windows lets a model
  use the computer's memory in its place: the model then starts, but it takes memory the rest
  of the computer needs, and one such start left Relay without a response for half a
  minute. Relay no longer starts it that way by itself. A start that runs out of memory after all says
  **The GPU ran out of memory**. Unload the chat model or close another program that uses the
  GPU, then press **Run**. After a start that failed, Relay does not try
  again with every question: for five minutes a question goes to TypeSafe, or without its key
  gets no answer, and then the next question starts the model again. **Run** starts it at any
  time.
- **Local, in this app** — download a GGUF from Hugging Face and run it on a llama.cpp server the
  app manages for you. Models start when you press **Load**. To restore the last loaded model on
  every app launch, enable **Load the last local model when Relay AI starts** in **Settings >
  Local models**. This saves immediately and applies to the next startup; changing it does not
  stop a running model. While that model loads, a new chat says **Your local model is loading**; you can
  write your message and send it when the model is ready. A download that is interrupted goes on where it stopped: a lost connection
  is made again by itself for about two minutes, and after that, after **Pause** or after Relay was
  closed, **Get models** shows the unfinished download with what is kept and the buttons **Continue** and
  **Remove**. When the installed llama.cpp does not know the model type of a GGUF, for example of one
  made for another program, the review says so before the download. For each model the library also
  shows how to run the same file under Ollama, LM Studio, vLLM or SGLang if you would rather. Settings → Local models shows the
  context window the server actually gave you and what limited it, and the measured speed of your
  recent runs at each reasoning level.
- **Ollama**, local or on your network, with bounded LAN discovery.
- **Any OpenAI-compatible endpoint**, and Anthropic's API.
- **A router with several ports**, such as NVIDIA PAIR, as one connection: **Add connection →
  NVIDIA PAIR**, or **Further server URLs** under a connection's **Advanced options**. The model
  menu lists the models of every address together, and each request goes to the address that lists
  its model. **Test connection** warns when the default model or a bot's model is missing from the
  server's list, and shows the context each listed model really gets.
- **Several models behind one llama.cpp port.** A model server on this computer answers one
  request at a time, and the activity shows **Waiting for model slot** meanwhile. A llama.cpp
  router (llama-server with several models, the llama.cpp port of NVIDIA PAIR) runs each model in
  a server of its own, so each of its models has its own slot: bots and chats on different models
  answer at the same time, and one model still takes its requests in turn. The app also asks such
  a router for each model's own chat template, window and image input.
- **Remote models over Tailscale** — open **Settings → Connections → Tailscale**
  to read the local client's status and choose a device. Pick Ollama, llama.cpp,
  vLLM, LM Studio or an OpenAI-compatible server, adjust its URL/port, test the
  model list, then **Save settings** to include the filled form. **Add connection**
  lets you prepare several servers before saving. Drafts survive section switches,
  and a section with unsaved edits is marked with a dot. Closing Settings (Escape, ×,
  Back to chat) or opening a chat, a new chat or Tasks while edits are unsaved asks you to
  **Save settings**, **Discard changes** or **Keep editing** first; Escape inside a
  field never closes Settings. Saved models appear in the picker without restarting. Manual URLs work even when
  local device discovery is unavailable. See [setup and troubleshooting](TAILSCALE.md).

Open **Agents** to search by name, description, model, connection or status. Each card opens the agent’s
chat or settings. **Settings → Appearance → Gradient** gives the welcome page and the conversation the same
dark background. The active chat is highlighted, and a long task plan follows the current step.

The model picker is per bot, and remembers. Differences between backends — whether a server
accepts a named tool choice, a thinking field, a reasoning budget — are detected once per endpoint
and worked around, not configured by you. For local thinking models the reasoning level
(Off / Low / Medium / High) is in the model menu.

A connection's **Reasoning** setting (Settings → Connections) says how much its models think.
On a server of your own that cannot limit thinking itself, Low and Medium are limits the app
keeps: when a model's thinking passes 1,024 or 2,048 tokens before it has said or done
anything, the app ends that request and asks again without thinking. The chat shows the step
as "Thinking limit reached". Auto, High and Max think as long as the model wants. The limit
saves time on a model that deliberates at length over a simple decision; on a problem that
needs the long thought, the shorter answer can be wrong, and a model may give none at all
when asked again: the run then ends as "Needs attention" with its closing summary and says
that the thinking was ended at its limit. Some servers go on thinking although thinking was
switched off. There the app ends the request at 2,048 tokens too, and asks for one small step
instead, as long as the run has another step to take.

The app tells you the smallest context window a local model needs to work as an agent, because
the tool definitions travel in every request.

---

## Your data

Everything is in SQLite in your profile. Keys you save are encrypted with the operating system's
key store (DPAPI on Windows, Keychain on macOS); `config.env` keeps only a marker.

**The conversations back themselves up.** Once a day the database copies itself into
`<profile>\backups\`, keeping the last seven. The copy is written under a temporary name and
renamed only when it is complete, so an interrupted backup never replaces a good one.

**What is kept of a deleted chat** is a row of numbers for each of its runs: which bot and model
worked in which role, how the run ended, when, how many requests and tokens it used, and what it
met on the way: which of the app's safeguards acted, which of its own tools failed and how
often. No title, message, file name or other text, not the name of a tool of a server you
installed, and nothing that leads back to the chat. A team's record, and what Relay learns from
its own runs, would otherwise vanish with every chat you tidy away. Nothing is kept of a chat you
delete together with what the bots learned from it, and **Keep outcome counts of deleted
chats** in Settings turns the record off and deletes what it holds.

**Deleting a chat** erases its messages from the database file itself (SQLite `secure_delete`
and the search index's own secure delete, written through at once rather than when the app
quits), not just from the list. The last seven backups taken before still hold it until newer
ones replace them, which can take weeks, since one is taken only on a day the app starts; so does
a database an earlier restore set aside. Restoring a backup brings it back; the delete dialog
says so.

**Also remove it from backups** — in the delete dialog under **Also remove notes or backup copies…**,
or **Also remove the chat from daily backups** under **Options** beside **Undo** — takes the chat out of
those backups too, once it is deleted. Each backup that holds it is copied; the chat is deleted
from the copy as from the database itself (its worker chats, attachments, runs and search entries
with it, and what it taught if you chose to forget that too); and the copy is compacted, so no free
page keeps its text, then renamed over the backup, which keeps its date. A backup is never edited
in place, so an interruption leaves it as it was. It is off unless you tick it, because the backups
are how a chat deleted by mistake comes back. It runs in the background, so the app stays usable
however long the history: a note above the message box says how far it is and when it is done,
and **Settings → Backup & restore** shows it too, with **Back up now** and **Restore** waiting until it
has finished. If the app is closed before then, it is finished the next time the app starts, and
the copy it was editing is deleted first. A backup that cannot be rewritten is reported, and
**Settings → Backup & restore** shows which and why. A database an earlier restore set aside is not
changed.

Set up **Obsidian** export in **Settings → Obsidian**, then use **Chat options → Export chat to Obsidian**
in the header, or the export buttons in run details and files. Reports, notes and code
reviews land in your vault under the bot that produced them, dated —
`Agents/Einstein/Reports/2026-10-05 Plague in Siberia.md`. Exporting the same thing twice in a day
gives `(2)`; nothing is overwritten.

---

## Known limits

- **The installers are not signed.** Windows will show a SmartScreen warning.
- **Nothing automatically launches the packaged installer's app.** The release audit checks package
  integrity and executes nothing — that is what `arm64NativeExecution: false` in its proof means, and
  it says the same on x64. The app itself is developed and used on Windows ARM64 daily; what has no
  check is the installed build starting from its own installer rather than from a development one.
- **Google Workspace changes** require Write or Delete. Only specific task cleanup rules can preapprove deletions.
- **macOS builds** must be produced on a Mac; they are not made by the Windows pipeline.
- **The agents' browser is the agent's**, not yours — it has no bookmarks, no profile, no sign-ins
  carried over from Chrome. **Pair Chrome browser** explicitly connects one of your
  existing tabs instead; its sign-in remains in that tab.
- **Nothing cleans the working folder.** Generated images in particular can be large, and the
  workspace browser shows what is there, not what it costs.
