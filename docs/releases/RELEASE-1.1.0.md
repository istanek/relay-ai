# RTX SPARK AI 1.1.0

Windows release following 1.0.6, built from the work of 2026-09-24 to
2026-10-02: local models that reuse their prompt cache across rounds and runs,
the local server's context window and each model's reasoning (with thinking
budgets) chosen in the app, a chat that takes new messages while the agent
works, tools that cope with Windows PowerShell 5.1 and small models, saved
keys encrypted at rest and kept out of the agent's commands, Jev abstentions
that no longer stop a run, a rebuilt Local models page and a built-in browser
for the agent.

## What changed

### Local models: a prompt cache that holds

On the author's laptop, a Qwen3-Coder-Next round whose prompt exactly extended
the previous one started answering in 0.5-1 s; a round whose prompt changed
near its start took 14-20 s, and most rounds were of that kind (the app's own
log of 23-25 September, before these changes). The prompt now changes only at
its end.

- **One prompt that only grows within a run.** Every request of a run starts
  with the previous request byte for byte, so llama.cpp and cloud prompt
  caches reuse it. What used to change the start of the prompt on every
  request is fixed for the run: the clock shows when the run started, the
  response budget is the run's ceiling (a smaller limit for one request is a
  note at the end), the task state is a snapshot from the run's start (limits
  are still enforced live), the X search allowance is a fixed text with the
  passes left in each result, and the memory snapshot is ranked once per bot.
- **...and across runs.** The first system message (identity, SOUL and USER,
  the memory snapshot) is kept per conversation and bot and rebuilt only when
  SOUL, USER or the workspace changes, a memory note in it is forgotten, or
  memory changed since then passes 3,800 characters. What is fixed for one
  run (date and start time, task state, memory notes changed since, a
  carried-over contract and plan, the scheduled-run and Continue texts) is a
  run context block just before the run's first message, labelled as coming
  from the app, not the user. What changes during a run (requests left at 5
  or fewer, a response limit below the ceiling, a progress correction, the Jev
  repair, a changed handoff reference) is a short note after the latest tool
  results. The model is never told it has more room than the request allows,
  and a memory note you forget also leaves the stored run blocks.
- **What the replay shows.** For a scripted two-run coding conversation, the
  share of each request that the previous request had already processed went
  from 23% (0% when rounds were a minute apart) to 95% on llama.cpp at a 256k
  window, and from 44-66% to 94% for cloud providers that send tools first; at
  32k it is 93% and 92%. A follow-up run's first request now starts with 100%
  of the previous request on llama.cpp and 99% on cloud, where at most 10.4 of
  its 52.5 KB matched before. At 256k, 13 of 13 warm requests used to
  re-process more than half the prompt; now none does outside a compaction
  step. *(replay)*
- **History packed by budget, compaction with hysteresis.** Tool results stay
  whole until a compaction step packs them; packing a result just because it
  was two requests old is gone (at 256k a 20 KB file read stays whole in all
  11 later requests, *replay*). When a request passes 90% of the history
  budget, one step packs the oldest results and large past write and edit
  arguments, then leaves out the oldest exchanges until 60% is reached, never
  the latest request, the last tool results or the current run's block. Its
  summary of the earlier conversation, with the contract and plan of that
  moment, is built once, stored and sent as the first history message; the
  requests after it only append. A step that would not shrink the prompt is
  not taken, and a run's first request brings back history compacted for a
  smaller window once it fits again. With a summary model configured, it is
  asked only about results a step packs. At 16k, steps fell from 10 to 7 of 13
  requests and the re-processed prompt from 58.7 to 51.1 KB *(replay, without
  the browser tool; see the browser's cost below)*.
- **Room for history on small windows.** Below a 64k window, history is
  planned against a quarter of the window for the answer (at least 4 KiB, at
  most the run's output ceiling) instead of the whole 16,384-token ceiling;
  each request still gets all the output room its actual prompt leaves. With a
  25-tool catalog, head and history get 5,514 tokens at 16k (1.0.6: 4,174),
  16,462 at 32k (8,270) and 28,750 at 48k (24,654); 64k and above are
  unchanged. In a scripted 16k run each request kept about 2,700 tokens for
  its answer, and a retry after the server rejected the context keeps about
  840.
- **Hybrid and sliding-window models keep closer checkpoints.** Hybrid models
  such as Qwen3-Coder-Next and Qwen3.8 and sliding-window models such as
  Laguna cannot roll their state back to any point, so llama-server reuses a
  cached prompt only up to its last checkpoint before the first change; with
  its default spacing of at least 8,192 tokens, the changes the author's log
  showed 5-7k tokens in meant processing everything again. Such models now
  start with `--checkpoint-min-step 1024` and `--ctx-checkpoints 8` when the
  llama-server build lists those flags (b10360 otherwise keeps 32 per slot:
  2.4 GiB per slot for Qwen3-Coder-Next, 4.8 GiB for Qwen3.8); a value set in
  `LLAMA_EXTRA_ARGS` or llama-server's own variables is kept.
- **Cloud discovery cached.** Every run used to ask a cloud provider about the
  model first (1.9-2.4 s per run in the author's log). The answers are now
  kept for 10 minutes per connection and model and shared by delegated workers
  starting together; a probe gets 5 s, a failed one keeps the last complete
  answer and is retried after a minute, and saving connections clears the
  cache. Servers on this computer or the LAN are still asked every run (2 s).
  When Ollama reports no reasoning levels for glm-5.3-flash, glm-5.3 or
  kimi-k3, built-in ones apply, so Auto still runs them at "high".
- **Speed you can see.** Each model request writes one `run.round` log line
  (timings, prompt and cached tokens, prefill and generation rates, thinking
  tokens; numbers and ids only) and each run a `run.capacity` line (window and
  what limited it, output ceiling, reasoning). Settings > Diagnostics has a
  Speed table per model and reasoning level (runs, window, first token, answer
  start, generation, prefill, cache reuse, thinking per request, the model's
  share of the run's time) and a Recent runs list labelled chat, worker or
  scheduled; a value a provider does not report is a dash, never a zero. The
  run receipt shows the generation rate next to the whole-run rate.

### The local server window in Settings

- **Server context window.** The window llama-server starts with came from
  `LLAMA_MAX_CTX` in `config.env`, which the app did not show; on the author's
  laptop it held the local server at 32,768 tokens while the Agent context
  window said 262,144. It is now the Server context window, on the
  Local · llama.cpp connection and on the Local models page, saved as soon as
  it changes: the server starts with that window, with `LLAMA_MAX_CTX` while
  the field is empty, or else with the Agent context window, never above the
  model's trained length. Next to it and in Diagnostics (Local model server),
  the app says what limits the agent's window (trained length, the field,
  `LLAMA_MAX_CTX`, the Agent setting, the window and slots the server reports,
  a memory estimate), compares the window the server was started with against
  the next Load, says when slots split it and when a Reload is needed, and
  tells a model that alone exceeds the memory budget from one that leaves
  almost nothing for the context. The local window needs only the tools'
  minimum of 16,000 tokens, not output plus tools.
- **Memory estimates for hybrid models.** The fit check reads a hybrid model's
  layout from its GGUF header: only every fourth layer keeps a key/value cache
  (24 KiB per token for Qwen3-Coder-Next, 64 KiB for Qwen3.8-27B), plus the
  recurrent state for every slot and the 8 checkpoints of a busy slot (75 MiB
  each for Qwen3-Coder-Next, about 150 MiB for Qwen3.8-27B). On N1X, Windows
  reports only the GPU's 16 GB carve-out, which is now added to RAM before the
  70% allowance (46.2 + 15.9 GiB give a 43.5 GiB budget). Qwen3-Coder-Next
  with a 32k window is now estimated at 42.2 GiB and no longer "not
  recommended"; about 90k tokens fit the budget. Download and image checks use
  the same window.

### Reasoning you choose

- **Per connection.** Settings > Connections > Reasoning offers Auto, Off,
  Low, Medium, High and Max for each connection (not yet for Claude). Auto
  runs Ollama models whose default is "max" (glm-5.3-flash, kimi-k3) at "high"
  and otherwise sends what 1.0.6 sent; Off never sends "none" or "false" to a
  model that cannot stop thinking, which gets its lowest level instead. A
  level a model does not list maps to the nearest one it does. Titles,
  summaries and lessons use each model's lowest level, so glm-5.3-flash, which
  cannot turn thinking off, gets "low" rather than "none". A server that
  rejects the reasoning field (400 or 422, or a 500 naming it) gets the
  request again without it, for that model only, before anything streams.
- **Per model, in the model menu.** The model menu has a Reasoning choice for
  the selected model: "Connection setting (<level>)" first, then the model's
  own levels. It is saved at once with the UI preferences, one entry per
  connection and model, and read when a run starts; during a run the menu
  still opens and says the change applies from the next message. The
  collapsed menu names a non-default choice ("· thinking off",
  "· low reasoning"), and the marker and the note under the choice follow
  what the model will really receive: a hosted API without a thinking switch
  shows no marker at Off and says so, glm-5.3-flash and grok behind a gateway
  show "low reasoning". A handoff recipient and delegated workers keep the
  choices of the run they belong to.
- **llama.cpp templates decide Auto and levels.** For a llama.cpp server on
  this computer or the LAN, the app reads the model's chat template: whether
  it thinks, its own default and the reasoning levels it names. Auto keeps the
  template's default. Laguna, whose template defaults to no thinking, thought
  under Auto because llama-server switches thinking on; it now does not, and
  On asks it to think. Levels map to what the template names: on Qwen3.8,
  Low and Medium send "low" and "medium" and Max "xhigh"; before, High and Max
  sent "high", a value Qwen3.8's template refuses.
- **Thinking budgets: Low and Medium for local thinking models.** On
  llama-server b10360 or newer, Low and Medium cap a local model's thinking
  per request at 1,024 and 2,048 tokens. The server then adds a closing line
  ("Thinking budget reached. My reply is now only the tool call or the final
  answer, without showing any more work.") and the model answers or calls a
  tool. High has no budget (Qwen3.8 keeps its own xhigh depth; on older builds
  High sends "medium"); Off, Auto and the floors for output recovery and
  closing answers are unchanged. For such a server the model menu offers Off,
  Low, Medium and High instead of On and Off, and the Local connection's
  Reasoning setting offers the same levels; the server's build is remembered,
  so a slow `/props` answer no longer runs Low and Medium without a cap, and a
  server that rejects the field gets the request again without it. The
  per-request budget also overrides a `--reasoning-budget` set in
  `LLAMA_EXTRA_ARGS`. Measured on the author's laptop with Laguna-XS-2.1 (one
  fixed prompt, two seeds): the answer was complete after about 2 s with
  thinking off, 15 s at Low, 30 s at Medium and 68-84 s at High, every answer
  right; in rounds with one tool Low reached the call after 21-42 s against
  41-61 s at High. After a cut Laguna still writes out its working before the
  call, with either wording of the closing line. On is now recorded apart from
  Auto, and the Local models card shows the speed at the level the next run
  starts at.
- **Reasoning sent back to local thinking models: built, measured, off.**
  Thinking models on llama.cpp can be given their earlier reasoning back so the
  server's cached prompt matches exactly. Measured with replays of short and
  long conversations, this helped only short, light conversations (two runs:
  29 KB re-processed instead of 40 KB) and cost more elsewhere, because carried
  reasoning fills the history budget and every cold start processes it again
  (128k window, 120 rounds: 333 KB instead of 135 KB and two compaction steps
  instead of none; 256k, 200 rounds: 466 KB instead of 226 KB; *replay*).
  llama-server b10360 also keeps a checkpoint just before the end of every
  prompt, so a turn sent without its reasoning costs only its visible text.
  It is off by default; `SPARK_REASONING_ECHO=run` or `all` turns it on for
  measurements.

### Keep talking while the agent works

- **Type while the agent works.** The composer stays open during a run. Enter
  queues a message; the agent receives it at the start of its next step,
  after the current tool results, and a message queued during the final answer
  keeps the run going. Queued messages show above the composer and can be
  removed until taken; a delivered one starts a new turn. What the run did not
  take is sent as the next request after a delivered answer, or put back into
  the composer. Jev judges the answer against the request as extended. Stop
  stays a separate button.
- **Send now.** A queued message can interrupt the current step (Send now on
  the queued list, or Ctrl+Enter). The step keeps its partial text, never runs
  a half-received tool call, and tells the model that each call of that step
  was interrupted by the user; closing steps cannot be interrupted.
- **Recovery from every output cutoff.** Until now only a cutoff during
  reasoning recovered, so a model that spent its 16k response on one large
  file ended the run after a single request (glm-5.3-flash on Ollama cloud:
  197 s, no file). A cut-off tool call is now reported by name and size and
  never executed, with a request to build the file in smaller steps; a cut-off
  answer keeps its text and continues where it stopped. Recovery runs at most
  twice per run and never in two consecutive rounds.

### Tools that hold up on Windows and with small models

- **Attachments are workspace files.** A sent attachment is copied byte for
  byte into `attachments/` in the run's workspace, so the agent can open a
  pasted screenshot with `view_image`, use it in a command or reference it
  from an HTML page. The model reads "saved as attachments/hero.png" on the
  line it already receives; the sent chip shows the path, or a short note if
  saving failed (the message is sent either way). A different file is never
  overwritten (`-2`, `-3`, …), identical bytes reuse the file already there,
  pasted screenshots get a readable name such as
  `screenshot-2026-09-29-2315.png`, and writes go through the file tools' path
  confinement. Originals wait in the profile between upload and send and are
  deleted when sent, or after a day. Settings > Agent > Save chat attachments
  into the workspace turns this off; the setting at the moment of sending
  decides.
- **Empty values from small models.** An empty optional path now means the
  workspace root for `list_files` and `search_files` and `SKILL.md` for
  `read_skill`, and a contract check with an empty target is dropped with a
  note instead of rejecting the whole contract; each used to cost a round. A
  path that names what to read or change is never guessed.
- **A second chat waits for the workspace.** One chat at a time changes files
  in a workspace. A second chat's write used to fail at once, and models
  retried it until the repeated-calls guard ended their run (seen in the
  author's runs). It now waits for up to a minute, never into its run's
  closing reserve; the tool row shows which chat it waits for, and Stop or
  Send now end the wait. If the workspace is still taken, the action fails as
  `workspace_busy`, which tells the model not to repeat it and does not name
  the other chat.
- **Background commands.** `run_command` with `background: true` starts a dev
  server or watcher and returns its process id and first output: at once if
  it exits, half a second after a line that looks like readiness, two seconds
  after output stops, or after ten seconds. It passes the same approvals,
  command safety and Windows job as any command and belongs to its run: when
  the run ends, the whole process tree is stopped (the run waits at most
  20 s). Repeating the same call reads the output since the last report
  without starting a second copy; at most four run at once per run. It does
  not outlive the app, and after a crash the next start releases the workspace
  it held. The tool description is no larger than before.
- **`&&` and `||` in Windows PowerShell 5.1.** Commands run in Windows
  PowerShell 5.1, which rejects `cd app && npm install`; models write such
  chains constantly, and each attempt cost a failed round. A top-level chain
  is now rewritten into 5.1 statements with PowerShell 7's meaning, and a chain
  that fails at its end still exits with code 1. Strings, comments, blocks,
  here-strings and anything uncertain are left unchanged; the result shows the
  command as the model wrote it.
- **PowerShell errors as plain text.** PowerShell's own records on stderr
  (about 1.3 KB of CLIXML in every command result) are turned into the text a
  console shows, so errors are readable and every result is shorter.

### Security

- **Commands no longer see the app's keys.** Every process the model controls
  used to inherit the app's environment, so a command such as
  `$env:<ID>_KEY` (or an install script, or a prompt-injected one-liner) could
  read every saved API key. Commands and background commands, the development
  runtimes, runtime and skill unpacking and stdio MCP servers now start from
  the environment the app was launched with, without any name `config.env` or
  `.env.local` defines, the app's internal and session variables, or a key
  from its settings; PATH, proxies and your own variables stay. Side effects:
  `npm install` in a workspace no longer runs with `NODE_ENV=production` (it
  installs devDependencies again), `next build` in a workspace no longer reads
  this app's standalone configuration, `PORT` is not inherited, and stdio MCP
  servers get the cleaned user environment plus their own settings instead of
  the MCP SDK's short default list. llama-server and the hardware probes,
  which only the user starts, keep the app's environment. This is not a
  sandbox: a command still runs as you.
- **Saved keys encrypted at rest.** Connection, Jev, search, Hugging Face and
  MCP keys (MCP tokens and env values by server) are now kept in
  `config.secrets.json` in the profile, encrypted with the operating system's
  key store (DPAPI on Windows), and decrypted into memory only when the app
  starts. `config.env` keeps a `saved-encrypted:NAME` marker in place of each.
  The first start moves existing keys out of `config.env` automatically and
  leaves every other byte of the file as it was. This protects a copied
  profile or backup and the file read as text; it does not stop another
  program running as you, which can ask Windows to decrypt the keys.
- **No save loses or exposes a key.** A save never deletes a key it could not
  see: a writer that cannot open the store (1.0.6, a start where the OS key
  store is unavailable, a store another program holds) copies the marker back,
  so an empty `NAME=` always means a removal. A save that cannot read the store
  is refused with nothing written and says why, and if the OS key store is lost
  during a session, a save keeps the markers of unchanged keys instead of
  writing them out in plain text. Settings > Diagnostics says how keys are
  kept and names the keys that did not open (a store copied from another
  computer is kept aside and tried again at every start). The log, Diagnostics,
  downloaded run records, bot exports, Obsidian exports and snapshots, and Jev
  evidence remove every known key by value; a bot export marks which
  connections need their key entered again, and the import lists them.
- **Commands that reach for the keys ask, even in Auto mode.** A model's
  command, a script it writes, or a stdio MCP server it installs pauses for
  approval when it reaches for the profile folder, `config.env`, the key store
  or `Local State`, or for the operating system's decryption (DPAPI and its
  PowerShell routes), and so does any encoded command or one that decodes and
  runs text. This is a text heuristic: `docs/reports/ARCHITECTURE-DATA.md` lists what
  passes (names built at run time, other encodings, a script fetched from the
  web or saved under another extension, anything you run yourself).
  Workspace files named `config.env`, a repository called `spark-chat` and
  reports that mention DPAPI run on.

### Jev review

- **Follow-ups bring their earlier evidence.** In the author's runs of 23-25
  September, 4 of the 6 Jev abstentions were follow-up runs whose answer
  summed up the previous run's work while Jev received only the current run's
  tool results. A follow-up with at most 3 tool results of its own now gives
  Jev the newest 8 results of earlier runs in the conversation, marked as
  earlier-run evidence, in what its own results leave of the 18 KB evidence
  budget; such a result supports a claim about that earlier action, not that
  it ran again. A failed action is no longer treated as repaired by a
  different later one (a failed lint was matched with a passing test once long
  arguments had been cut).
- **An abstention completes the run.** When Jev cannot decide, the run now
  completes with a "Jev: not verified" badge whose tooltip says why; there is
  no banner and no Continue, and the Jev step shows a neutral "?". A favorable
  review that saw only excerpts completes the same way (it was "Jev: partial
  review"), and so does a run whose answer drew a concern, was repaired, and
  then got an abstention; the withdrawn answer's concern stays visible as "!"
  on its step. This reverses the 1.0.5 rule that every uncertain review needs
  review: in the author's runs of 23-25 September, 9 of 20 runs ended
  needs_review and 6 of those were abstentions, not problems. Not-verified
  runs save no lessons, scheduled tasks count them as delivered, and the run
  record, Diagnostics, the Obsidian report, the run journal, Tasks and
  delegated workers' results say the same.
- **A clear lean toward a problem still needs review.** needs_review stays
  for a concern that survives its one repair, an answer that explains a
  blocker, an abstention that leans toward a problem, loops, failed checks and
  unfinished handoffs. An abstention leans when at least 70% of the
  probability that decides it is on the problem side: an unsupported-completion
  figure of 0.70 or more, "explains a blocker" plus "other" against "provides
  the outcome", or, for a criterion, "unmet" against "met" once those two hold
  at least half the probability. A research-grounding answer no longer leans
  (at 0.30 or less it is already a concern). Such a run shows "Jev: possible
  concern", a Review needed banner naming where each answer leans, and
  Continue, and that sentence is its recorded reason. Each review stores the
  cut it was routed at, so older runs read as they ended, and the
  `review.finished` log line (one per review, numbers and ids only) carries
  the probabilities needed to re-check the cut. On the recorded results of the
  labelled set (40 tasks, two passes), all 40 concerns still need review and
  all 28 supported answers complete; of the 12 abstentions, 8 explained
  blockers still need review and 4 complete as not verified, at every cut from
  0.55 to 0.80.

### Local models page

- **Three views.** Settings > Local models used to be one long column of
  first-run material and look-alike disclosures, with the running model, its
  window and Stop at the very end. It is now three views under a row that
  stays in place: Installed (the default once anything is installed), Get
  models and Advanced.
- **What runs now.** Installed opens on a card with the model and its port,
  the only Reload and Stop (each says why when it cannot be used), the Server
  context window with one line on what limits it, the memory estimate and the
  running model's measured speed at the reasoning level its next run starts
  at. With no model running, the card shows only the window the next Load
  starts with; Reload is highlighted while the running server still has the
  old window. Each installed model has at most two chips, one action (Load,
  or Running) and Details with image support, the file and Delete. Changing
  the window before the first Load adds the Local · llama.cpp connection, as
  the first Load would.
- **Get models and Advanced.** Get models shows transfers and their results
  (Load now; Try again for Hugging Face downloads), two recommendations that
  know what is installed or downloading, Hugging Face search in place, GGUF
  files already on this computer, and Review download as a step in place with
  the memory and disk check; every download check is unchanged. Advanced holds
  the llama-server path and setup, the Hugging Face token, the library folder
  and the transfer history.
- **From the model menu, and lighter.** The model menu's Local · llama.cpp
  group has Manage local models, which opens Settings on this page. Opening
  the page no longer rescans the model folders once per finished transfer, and
  the library polls every 1.5 s only while something transfers (otherwise
  every 10 s).

### Built-in browser

- **Why.** Agents drove Chrome through the agent-browser CLI skill, which
  starts PowerShell and an x64-emulated CLI for every step; one page open hung
  until the 120 s command timeout. The new `browser` tool runs on the Chromium
  already inside the desktop app, with no child process.
- **What the agent can do.** Open a workspace file or a web page, take a
  snapshot (visible text and up to 200 elements with references), click,
  type, press keys, scroll, wait, go back and take screenshots. Replies are at
  most 6 KB, verdict first, and after an action only what changed is sent;
  console errors and failed requests come with source and line, and canvas or
  WebGL pages report whether they drew and animate. Input waits for a newly
  loaded page's first paint, which Chromium needs before it takes clicks and
  keys. Screenshots are saved as `screenshots/browser-<hash>.png` and listed
  in the run receipt; their pixels go to the model only on a screenshot and
  only for models that take images. On the author's laptop a snapshot took
  1-3 ms, a click or typing 164-172 ms, a screenshot 16-44 ms and a run's
  first page about 0.6-1.6 s.
- **Live view.** While a run browses, the review panel shows the agent's page.
  It is view only: nothing in it clicks or types into the page. It shows the
  title, a read-only address (origin and path, never a query) with a
  Workspace file, Localhost or External site badge, what the agent is doing
  ("Clicking button 'Save'…", "Waiting for your approval: POST …"; element
  names and request lines, never typed text), the current page's console
  errors and failed requests, and End browser session, after which the agent
  is told you ended it. × closes only the panel; while the run has browsed,
  the "Agent browser" button in the top bar opens the view again, and a chat
  reopened while its run browses shows it once. Frames exist only in memory
  while the panel is watching (at most 4 a second, 960 px wide); they are
  never stored on disk, in the conversation or in a log, and never sent to
  the model.
- **Its own empty session.** Each run gets an offscreen 1280×800 page in its
  own in-memory session, with no cookies, sign-ins or app token, cleared and
  refusing every request once it closes (when the run ends, after 10 minutes
  idle, on Stop or on End browser session; Send now keeps the page). No page
  the app loads gets a TLS client certificate or integrated Windows sign-in
  (without this, a dotless intranet name received NTLM silently). File
  choosers, print, dialogs, permissions, downloads, popups, passkey prompts
  and clipboard shortcuts never reach the desktop.
- **Auto and Ask mode.** The browser screens every request that could change
  something on an external site (any method but GET, HEAD or OPTIONS to a host
  that is not loopback). In Auto mode it does not ask: a request the agent's
  click, typing or key caused is sent at once, as a person's click would, and
  the result lists it with the rest of that click's burst; if the action then
  times out, fails or is interrupted by Send now, the result still says what
  was already sent and not to repeat the action. In Ask mode such a request is
  held and the run pauses with "Allow this browser request?" ("Spark clicked
  'Place order'. The page now wants to send a form (POST) to shop.example.com
  (external site)."), Don't allow or Allow once; a decline is an answer the
  run continues from, and a declined request from the same control is
  cancelled without asking again in that run. In both modes, requests a page
  sends on its own and beacons are cancelled and counted, a redirect that would carry such a
  request on to another site is refused, and credentials never go to external
  sites: typing a password, card number, CVV, IBAN, PIN, one-time code or
  rodné číslo there is refused, as is any request carrying a password typed
  into the browser or held in a page's password field.
- **What it can reach.** Workspace files and public web pages. Never the app
  itself, a model server the app knows (its llama-server while it runs, Ollama
  on this computer and on the LAN, configured connections other than cloud
  APIs), loopback or private addresses from an external page, or files outside
  the workspace. Delegated workers do not get the tool.
- **Bots and guidance.** Spark and Mia (no tool list) and every bot whose list
  has `run_command` get the tool: Picaso and Einstein, and stored bots once at
  the first start (lists only gain it); Elon does not. Browser-like skills such
  as agent-browser carry a note pointing to the tool, and the first
  browser-like command of a run gets a hint. The app's capabilities list
  names the browser ("built-in · private session").
- **What it costs on small windows.** The tool's schema adds about 1.4 KB (478
  estimated tokens) to every request of a bot that has it. In the 16k replay
  the first response limit drops from 3,770 to 3,292 tokens, compaction steps
  rise from 7 to 10 and the re-processed prompt from 51.1 to 52.8 KB; at 32k
  the response limit is about 480-530 tokens lower and compaction is unchanged
  (one step). *(replay)*
- **HTML checks load CDN files.** `verify_task` now loads the public files a
  page takes from a CDN (for example three.js through an import map) and
  names their origins, and every reason a page failed is a line in its
  result, so the detail is never empty. Such pages now need the network to
  verify; offline they fail with a named `net::ERR_` code.

### Look and feel

- **Light appearance with the RTX Spark wallpaper.** The light theme (and
  System on a light Windows theme) paints the RTX Spark key-visual backdrop,
  without the laptop, behind half-transparent sidebar, top bar and main
  column. Dark looks exactly as before.
- **Black appearance.** Settings > Appearance offers Black: a true black
  background with neutral greys and the same accent.
- **Smooth long chats.** Scrolling a long chat jerked every 2 s, typing lagged
  and streaming saturated the window, because every render re-parsed and
  re-highlighted every reply (0.35-0.42 s for 40 long turns). Each turn now
  renders only when it changes, finished replies are cached, the live reply
  renders at most every 80-250 ms, and the chat follows the newest line by
  watching its size, letting go only when you scroll away yourself. Measured
  on the author's laptop with a 40-turn chat: long frames over 50 ms went from
  7 per 11 s of scrolling, 40 per 30 keystrokes and 52 per streamed reply to
  none, and a keystroke's handling time from 376 ms to 32 ms.
- **Settings in short windows, keyboard and screen readers.** Save settings
  and Done stay in view in short windows: the Settings card has two rows and
  its section list scrolls inside it (at 1024×600 the footer used to end
  135 px below the window, at 1280×680 59 px). On Local models, focus rings
  are drawn whole, controls that switch views move focus into the view they
  open, explanations open in place from an ⓘ button, progress figures that
  change on every poll are not read out, × buttons name what they dismiss, and
  the row of views scrolls with the page in a very short window (the app's
  720×520 minimum included).

### Reliability and smaller fixes

- **Cloud connections after sleep.** After the laptop woke, cloud Ollama
  stayed broken until the app restarted, while local models worked. The
  likely cause was the process's pool of network connections surviving the
  sleep. The app now replaces it when Windows reports resume or unlock (or a
  watchdog sees a clock gap) and asks for the model list again shortly after a
  remote error. Network errors name their cause ("fetch failed (ENOTFOUND)"),
  and the log records suspend, resume and each reset.
- **Stop ends a silent model stream.** On the Node 22 server used for
  development and tests, Stop, Send now and the run time limit could be
  ignored while a model stream sent nothing (a long llama.cpp prompt, a
  stalled server). The stream readers now cancel on abort. The desktop app's
  own runtime (Electron 44, Node 24) was measured and not affected.
- **A withdrawn answer is explained even in a full window.** At a nearly full
  16k window, the repair round after a Jev concern could drop the note saying
  the answer had been withdrawn; it now falls back to one short sentence.
- **Command receipts.** A failed, rejected or stopped command no longer
  crashes the chat window when its run receipt renders ("This page couldn't
  load"), and receipts stored that way open again.
- **No error dialogs from UI checks.** The UI test shell no longer pops up
  Electron's "A JavaScript error occurred in the main process" dialog, and the
  app's own request-header hook always answers, even while the app quits.
- **No import cycles.** A test now pins that the server code has no runtime
  import cycle (one appeared while the browser was merged and broke the build
  before it reached `main`).
- **Packaging.** Release uploads stream without fetch's 300-second header
  timeout (a 174 MiB upload outlived it on a slow link), and a file GitLab
  already stores with a matching SHA-256 is not sent again, so an interrupted
  publish resumes.
- **Measurement tools and documentation.** `scripts/prefix-replay.mjs`,
  `scripts/reasoning-long-run.mjs`, `scripts/speed-summary.mjs`,
  `scripts/probe-reasoning.mjs` and `scripts/probe-reasoning-budget.mjs`
  (owner-run; keys only from `PROBE_*` variables, never printed);
  `docs/architecture-overview.svg`, `docs/BROWSER.md`,
  `docs/THINKING-BUDGET.md`, and background commands and PowerShell's error
  stream in `docs/COMMAND-LIFETIME.md`.

## Upgrading

Close the app before installing. The profile is upgraded in place on the
first start.

- **Profile and history.** The database gains columns for prompt heads, run
  blocks and notes, compaction records, the reasoning horizon and attachment
  paths. Nothing is rewritten or removed; older conversations, runs, receipts
  and messages show as before, and history an older version compacted moves
  into the new layout on its next run. Diagnostics > Speed lists only runs
  recorded by this version.
- **One full prompt per existing conversation.** The first run of each
  existing conversation processes its prompt once in full, because its head is
  rebuilt in the new layout; later runs reuse it.
- **Local server window.** Nothing changes until the window is changed: the
  field shows the current `LLAMA_MAX_CTX`, noted as coming from `config.env`,
  and the next Load still uses it. Once changed, the window is stored on the
  Local · llama.cpp connection and `LLAMA_MAX_CTX` stays in `config.env` as an
  exact copy, because older builds start the local model from it alone; going
  back to 1.0.6 keeps the same window. Two differences from 1.0.6: while the
  field is empty, `LLAMA_MAX_CTX` sets the server's window even above the Agent
  context window (1.0.6 took the smaller; the agent itself still uses at most
  the Agent window), and a value below 16,000 is raised to 16,000 with a
  visible note. On the author's laptop the 32,768-token window stays until it
  is changed; the memory estimate next to it says what fits.
- **Hybrid and sliding-window models** get the new checkpoint flags at their
  next Load; Reload a running model to use them.
- **Auto reasoning changes for some models.** On Ollama, glm-5.3-flash and
  kimi-k3 now run at "high" instead of their default "max". Laguna on
  llama.cpp no longer thinks under Auto. grok and GPT behind the NVIDIA
  gateway no longer get the template's thinking switch under Auto, and output
  recovery and closing answers send them `reasoning_effort: "low"`. On
  llama-server b10360 or newer, a Local connection saved at High keeps
  Qwen3.8's own xhigh depth. A level chosen per connection or per model
  overrides Auto.
- **Per-model reasoning and older builds.** Per-model choices are stored with
  the UI preferences. An older build that saves any preference (theme, pins,
  panel width) drops them; switching between builds loses only those choices.
- **Attachments** are saved into `attachments/` of the workspace from the
  first message sent after the upgrade; Settings > Agent turns this off.
- **Jev outcomes.** Runs keep the status they ended with. A run that ended
  needs_review only because Jev abstained now shows "Jev: not verified" and
  still offers Continue, without a banner. A review stored without a cut reads
  at the earlier 0.60 and 0.40.
- **Workspace commands.** A project whose scripts relied on the app's own
  variables (`NODE_ENV=production`, `PORT`, a key defined in `config.env`) now
  has to set them itself; stdio MCP servers that need a variable from the
  app's configuration must name it in their own settings.
- **Saved keys.** The first start moves the keys in the profile's
  `config.env` into the encrypted `config.secrets.json` and leaves a
  `saved-encrypted:NAME` marker for each; nothing else in the file changes.
  Commented-out and `export NAME=` lines are not read by the app, so they are
  not moved: Diagnostics names them for you to remove. Never delete the
  profile's `Local State` file (a "clear Chromium cache" step would): it holds
  the key that opens the saved keys, which stay unreadable until it is
  restored. To remove a key by hand, leave `NAME=` empty instead of deleting
  the line. Scripts that read the installed `config.env`
  (`scripts/jev-eval.mjs`, `scripts/ui-real-services.mjs`) now need the key in
  their environment.
- **Going back to 1.0.6.** 1.0.6 cannot read the encrypted keys. Its Settings
  show them as saved, but services that need a key answer 401 until you enter
  that key again there. Enter again only the keys you need in 1.0.6: the
  others are kept and come back when you return to this version, a key entered
  in 1.0.6 replaces the saved one, and a key or connection you remove in 1.0.6
  stays removed. MCP servers' tokens and environment values are markers in
  1.0.6, so servers that need them do not start or authenticate there.
  Hugging Face gated downloads need the token entered again there. A scheduled
  task that runs in 1.0.6 on a connection with a saved key fails and, after
  three failures in a row (a one-time task after its first), stays paused
  until you resume it, also after you return.
- **Browser.** At the first start, Picaso, Einstein and stored bots whose
  tool list has `run_command` get the browser tool; Spark and Mia, which have
  no list, have it too. Each request of such a bot carries about 1.4 KB more
  (see the browser's cost above). On a 16k model, a bot limited to tool groups
  without Browser in Bot settings does not pay it.

## Downloads and continuing on another computer

The [GitLab release](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.1.0)
contains separate unsigned Windows installers:

- `RTX-Spark-AI-1.1.0-windows-x64-setup.exe` — Intel/AMD Windows.
- `RTX-Spark-AI-1.1.0-windows-arm64-setup.exe` — Windows on ARM.
- `SHA256SUMS.txt` and payload manifests for both architectures.

SHA-256:

```
ff306ce35f5df4eebf1848b48f0cf67b234c8ed9fcda319d4ad2889971630297  RTX-Spark-AI-1.1.0-windows-arm64-setup.exe
3a4b7131addfab99159a60ddf2a44652877299ff607028e1ea65cfb38535500f  RTX-Spark-AI-1.1.0-windows-x64-setup.exe
```

Close Spark before installing. Existing profile data is preserved, including
bots, connections and schedules. Installation on another computer requires
that computer's model connection and account setup; credentials, chat
history, workspace files (including saved attachments) and model weights are
not part of the source repository or installer. On another computer the Local
models page downloads local models again, and the Server context window and
reasoning choices are set there per connection and per model. Saved keys open
only for the same Windows user on the same computer, so they do not travel
with a copied profile: enter them again there (a store from another computer is
kept aside, never overwritten, and opens again if it comes back).

Start development from the [technical handoff](../reports/TECHNICAL-HANDOFF-LOG.md).

## Verification and limits

The installers were built from `main` at `bef6d3a` with the version set to
1.1.0. The release script audited the staged payload for secrets (17,559
files for x64, 17,558 for ARM64), extracted each NSIS installer again and
verified 17,631 and 17,630 files by SHA-256, and the architecture audit found
the expected 10 native binaries and one helper per architecture. That audit
is structural; ARM64 was run on the author's RTX Spark N1X laptop, x64 was
not run.

On `main` at `bef6d3a`, the merged tree, all 980 regression tests and
TypeScript passed (1.0.6 had 603). Each change was reviewed independently
before it was merged; findings that were not fixed are listed below. Release
source: tag `v1.1.0` on `main`.

**How the speed figures were obtained.** Figures marked *replay* come from
`scripts/prefix-replay.mjs` and `scripts/reasoning-long-run.mjs`: a scripted
coding conversation goes through the app's own prompt preparation against a
scripted provider, and a simulated server slot counts how much of each request
it would have to process again, for full-attention models and for hybrids with
a checkpoint every 1,024 tokens. No model runs, and the figures are bytes, not
seconds. Every change was also checked to keep 16k and 32k runs completing.

**Measured on the author's laptop** (NVIDIA RTX Spark N1X, 64 GB, Windows on
ARM; a shared machine with other work running):

- Before these changes, from the app's own log of 23-25 September:
  Qwen3-Coder-Next at a 32k server window started answering in 0.5-1.0 s when
  a round's prompt extended the previous one exactly and in 14-20 s when it
  did not; in one run 67 s of 74 s of model time was prompt processing.
  Laguna reused no cached tokens in any of 8 rounds (7.8-11 s of prompt
  processing each). ThinkingCap-Qwen3.8-27B processed prompts at 678 tok/s and
  generated 14.2 tok/s, 17.3 s to the first token for an 11.8k-token head.
  Cloud model discovery took 1.9-2.4 s per run.
- Thinking budgets on Laguna-XS-2.1 with llama-server b10360
  (`scripts/probe-reasoning-budget.mjs`), the long-chat scroll timings
  (`scripts/ui-scroll-perf.mjs`) and the browser's action timings.
- The memory figures for local models are the app's estimates from GGUF
  headers and the memory Windows reports, not measured use.

**Not yet measured live:** whether llama-server now reuses the prompt across
rounds and follow-ups on the author's models (cached tokens per round in
Diagnostics > Speed); the size of hybrid checkpoints in the server log;
thinking budgets on ThinkingCap-Qwen3.8-27B (at its 10-14 tok/s Low would cap
a round's thinking at about 75-100 s and Medium at 2.5-3.5 minutes) and their
effect on answer quality in agent rounds; Laguna under Auto and Qwen3.8 at
Max on the real server (checked against mock servers); a Czech follow-up after
the English run block (tests pass offline).

**Electron checks** ran against the built app of the merged tree with
isolated temporary profiles and mock providers, capturing only the app's own
window (`webContents.capturePage`): `ui-keys-at-rest` (including a 1.0.6 save,
a store that does not open, a failing OS key store and a store held during a
session), `ui-command-environment`, `ui-model-reasoning`,
`ui-reasoning-setting`, `ui-attachment-files`, `ui-local-models-page`,
`ui-local-model-connection`, `ui-model-fit`, `ui-jev-review`,
`ui-settings-footer` (every Settings section, 117 layouts compared with the
previous build), `ui-design`, `ui-smoke`, `ui-steering`,
`ui-diagnostics-tools`, `ui-bots-cron`, `ui-agent-browser` (including the live
view, Auto and Ask mode), `ui-browser` and `ui-http-perimeter`; earlier on the
merged branches also `ui-tool-robustness`, `ui-artifacts`, `ui-copy-search`,
`ui-handoff-views`, `ui-delegated-routing` and `ui-schedule-task`.
`ui-local-models-page` and `ui-keys-at-rest` can fail on a loaded machine (a
Refresh button or the Send button still disabled when the script clicks) and
passed when run again. The three browser checks refuse to run beside a
developer `.env.local`, so they ran from an isolated copy of the same tree and
build.

Known limits:

- Windows packages remain unsigned test distributions; no macOS binaries.
- Commands run as the user and are not sandboxed. Encryption at rest does not
  stop a program running as you from decrypting the saved keys, and the
  key-reach check is a text heuristic with documented gaps. llama-server and
  the hardware probes, which only the user starts, still receive the app's
  keys in their environment. Whether Chromium's renderer processes (the app's
  window, the HTML verifier and the agent browser's pages) inherit the main
  process's environment, which holds the decrypted keys, has not been
  verified; page scripts cannot read it, so only a renderer exploit could.
- The built-in browser runs only in the desktop app (not under `npm run dev`
  or in tests), and its offscreen rendering and input were measured only on
  Windows ARM64 with Electron 44.4.1. It is a policy over URLs, paths,
  elements and request methods, not an OS or network sandbox: a GET with side
  effects and messages over an open WebSocket are not screened, host names are
  not resolved (DNS rebinding passes the address rule), pages that load
  content with POST on external sites lose those requests, fields inside
  cross-site frames cannot be clicked or typed into, and in Auto mode a
  page's own timer post that fires during the agent's action is sent with it.
  Every attached screenshot is sent again in each later round (about 4,096
  estimated tokens). A Jev judgment never authorizes anything.
- 16k windows stay tight: the prompt head and tool catalog take about 11.3k
  tokens (about 11.8k with the browser tool), so a compaction step comes about
  every other round. The local window floor of 16,000 tokens leaves the
  browser's schema out, so a bot with the browser at that floor has less room
  for its answer.
- The closing answer (the forced final answer when a run's budget runs out)
  sends no tools, and output recovery and closing answers switch thinking off
  on llama.cpp thinking templates; each re-processes the prompt once.
  Switching thinking on or off, or the level on Qwen3.8, between runs does the
  same. The first run after an approved handoff re-processes its prompt once.
- llama-server's RAM prompt cache (`--cache-ram`, 8 GiB by default) is not in
  the memory estimate; a Qwen3.8-27B conversation of roughly 80-120k tokens no
  longer fits it, so its follow-ups start from scratch.
- The Jev cut of 70% is the owner's choice; the labelled set has no
  unsupported-completion value between 0.52 and 0.85, so it neither confirms
  nor rejects it, and the author's own stored judgments are still to be
  labelled.
- An action with an unknown outcome (a crash during a foreground command)
  still reserves its workspace with no way to resolve it in the app, and its
  conversation cannot be deleted. On macOS and Linux a hard-killed app leaves
  a background command's process group running.
- Windows PowerShell reports exit code 1, not the program's own code, after a
  failed native command.
- A forgotten memory note's text stays in the stored prompt state of
  conversations that never run again; it is not sent to any model.
- Not yet addressed from the 1.0.5 review: digest memory across runs and one
  thread per recurring task, the first-run experience without a configured
  model (including the LAN Ollama scan that can pick a colleague's server),
  and the specialist-suggestion heuristic tying Elon and Einstein on research
  requests.
