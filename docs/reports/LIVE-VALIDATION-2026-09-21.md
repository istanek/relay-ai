# Live validation: desktop and harness fixes

Native Windows x64, 2026-09-21. These checks use the actual application,
providers and filesystem. Mock regression tests are supplementary and are not
counted as live proof. The installed profile and workspace are preserved; live
tasks use separate profiles, databases and workspaces.

| Check | Actual execution | Result |
| --- | --- | --- |
| Local model load | Production `loadLocalModel` starts the existing CUDA x64 llama.cpp runtime and Qwen3.8-27B-UD-Q4_K_M on a separate loopback port with 32k context. | Loaded and reached serving state. The original installed app/server had been closed; an initial connection attempt correctly failed before the separate test runtime was started. |
| Complete handoff | Ollama Cloud Deepseek hands off to local Qwen/Mia after one named approval. Mia creates an offline HTML visualizer, repairs a failed check and verifies the file. | Completed in 209 seconds, 10 model rounds and 12 tool calls. Six acceptance checks passed; no second handoff approval. |
| Browser result | The resulting HTML runs in a real Electron browser. | Canvas pixels change during animation, remain stable while paused and resume after toggling. Controls are present; no JavaScript errors. |
| Delegated X research | The actual configured Grok model runs as a read-only delegated researcher and calls the configured X service once. | Worker completed with a source URL returned by the service. No fabricated provider response; original post content was not independently verified by this smoke test. |
| About and bot transfer | Actual Electron main process and application API; export, file chooser, import preview and confirmed import. | Manifest version and requested credit visible; four test bots exported and imported. |
| Paste handler and small window | Actual Electron/main/Next and upload API, with a dispatched clipboard event; editable draft, chat API and bot settings at 800 × 480. | PNG uploaded as an image attachment, draft retained, chat creation/deletion persisted, Save reachable. This did not exercise the native OS clipboard or a physical Ctrl+V. |
| Native OS clipboard preflight | Read-only Win32 enumeration of current clipboard formats, without reading content or launching a test app. | Eight formats included OLE DataObject/private data and native bitmap formats. Full restoration could not be guaranteed, so the clipboard was not overwritten and native paste was not attempted. Sequence number stayed 1840 → 1840. Proof: `tests/.tmp/native-clipboard-inspection-1790024471953/proof.json`. Native OS clipboard → Electron paste remains unverified. |
| Delete completed model task | Copy only the database from the genuine completed handoff, open its actual plan and generated HTML in the running application, then delete the chat through the UI. | Plan, activity and preview cleared; API returned 404 for the deleted chat. The original test history was unchanged. |
| MCP acceptance invalidation | Production tool dispatch and SDK client connect to a separate real stdio MCP server which rewrites a temporary file. | Actual file hashes changed; the old passing verification was cleared, contract weakening was refused, and a subsequent verification failed on the changed content. No model was involved in this mechanical boundary check. |
| Google grants | Native Electron secure storage, real account metadata, explicit Spark Gmail grant in the separate test profile, Save and reopen. | Grant persisted. No installed-profile grant was changed. |
| Google services | Actual requests using the account's existing OAuth credentials; no vault or network stubs. | The initial Gmail/Drive 403 identified disabled APIs. After the user enabled them, all three service checks passed; actual `gmail_search` returned one result and `gmail_read_thread` read one message. No mail contents or credentials are included in proof logs. |
| Google unsaved selections | Expire only the copied credential cache timestamp, retain an unsaved bot-access edit and run Test connection against Google. | Actual OAuth refresh changed account metadata; the unsaved edit stayed selected as intended. Installed credentials and settings remained unchanged. |
| Agent Gmail task | Actual application chat API, local Qwen and real Gmail search under the saved bot grant. | Completed in two real model rounds with one successful `gmail_search`, one result and a count-only reply. No cloud model received mail metadata. |
| Context pressure | Real local model coding, continuation of the same task and independent Electron browser check. | Twelve compactions and ten exact recoverable argument archives observed in the initial run, with later edits. The model copied a historical excerpt marker into JSON and stopped at 24 rounds. Source now uses opaque references and rejects its own archived placeholders before writes. The actual Continue retained the original history, contract and checker but exhausted 12 more rounds in 80 seconds reading/searching/recalling without a repair. The browser confirmed invalid JSON and a nonworking animation. **Failed full stress task; not a reliability pass.** |
| Generated-image preview | Prepared actual cloud chat and one image-generation request. | Not yet executed: automatic approval review requires explicit confirmation of the potentially billed image request. |

An external-cloud version of the Gmail check was rejected by automatic approval
review. The completed check used the local model; no mail metadata was sent to
a cloud model by that blocked attempt.
Native ARM64 execution requires an ARM64 host and has not been performed here.
The final supplementary suite passed 391/391 tests, including the internal
placeholder guard. TypeScript and the isolated production build/bundle passed.
These checks do not override the failed live stress task.
The test-owned local model runtime was stopped after validation. No installed
profile was edited. No installer or release was published by this validation;
the user explicitly requested architecture review before any new installer.

Temporary evidence stays under `tests/.tmp` and is excluded from source:
`live-handoff-e2e/result.json`, `live-handoff-e2e/visualizer.png`,
`live-delegated-x/proof.json`, `live-settings-google/google-proof.json`,
`live-settings-google/local-agent-proof.json` and the
`real-local-ui-*` proof/screenshot directory. The unsuccessful stress task and
continuation retain `live-compaction-J0d3tv/live-smoke-report.json`,
`live-compaction-J0d3tv/continue-smoke-report.json` and
`live-compaction-J0d3tv/browser-result.json`; neither its checker nor its original
history was weakened to obtain a pass. Google proof contains only outcome
metadata, never credentials or email contents.
