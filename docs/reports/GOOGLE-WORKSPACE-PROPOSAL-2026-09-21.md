# Google Workspace and Gmail for agents

Original proposal, 2026-09-21. The first read-only implementation is now in source;
see [setup and current behavior](../GOOGLE-WORKSPACE.md). The sections below retain
the original architecture target and future phases, not a shipped-feature list.
Scope: Google Workspace, including Gmail, Drive/Documents and Calendar.
Google Chat Spaces is outside the first version.

## Recommended experience

Use **Settings > Accounts and MCP > Connect Google Workspace**, above the
existing MCP servers. The user signs
in with Google in their normal browser, selects services and chooses which bots
may use the account. Model connections keep their existing settings page.

The account card shows the email address, enabled services, connection status,
**Test connection**, **Manage access**, **Reconnect** and **Disconnect**.
Statuses distinguish connected, partially authorized, sign-in required, offline
and blocked by the organization. One unavailable service must not disable others.

In **Bot settings > Accounts & apps**, choose the account and capabilities:

| Service | First version | Subsequent capabilities |
| --- | --- | --- |
| Gmail | Search messages, read threads and prepare reply text in Spark | Save Gmail drafts; send an explicitly requested reply |
| Drive / Docs | Find files, read supported documents, return source links | Create and update documents; structured Sheets and Slides tools |
| Calendar | Read events from selected calendars and prepare meeting suggestions | Check availability and create/update events |

New bots start without account grants. The connection wizard explicitly assigns
initial access to the selected bot. The first delivery supports one Google
account, with account IDs throughout the design so personal/work accounts can
be added without changing tool contracts later.

Useful end-to-end tasks:

- "Summarize important mail from today and list what needs my reply."
- "Find the project document mentioned in this email and prepare an answer."
- "Prepare me for tomorrow's meetings using the calendar, mail and documents."
- "At 08:30 on weekdays, prepare a mail and meeting briefing in Spark."

Every answer links back to the messages, files or events it used. Scheduled
briefings reuse the existing scheduler and require Spark and the computer to
remain running. An incoming-mail background service is a later feature.

## Architecture recommendation

Implement a built-in Google connector using Google's APIs behind a small shared
connector interface. Keep account setup, credentials, tool permissions and error
handling inside Spark. Existing MCP support remains useful for other services;
it does not currently provide a working Google sign-in experience.

```mermaid
flowchart LR
    A[Account setup] --> B[Google sign-in]
    B --> C[Local credential vault]
    D[Agent or scheduled task] --> E[Account and capability checks]
    E --> F[Google connector]
    C --> F
    F --> G[Gmail]
    F --> H[Drive and Docs]
    F --> I[Calendar]
```

Separate three concepts: the account's Google-granted scopes, the capabilities
enabled for a bot, and authorization for the current task. A Google consent
grant alone must not authorize a bot to send mail or modify documents.

| Area | Existing integration point | Proposed change |
| --- | --- | --- |
| Settings | `app/AgentSettings.tsx`, `app/IntegrationsSettings.tsx` | Add an Accounts & apps section and a dedicated account component |
| Bot access | `lib/team/botTypes.ts`, `lib/team/bots.ts`, `app/BotSettings.tsx` | Persist and validate account/capability grants |
| Desktop account setup | `electron/main.js` | Own browser sign-in, callback lifecycle and encrypted credential access |
| Persistence | `lib/storage/db.ts`, `lib/security/credentials.ts` | Store public account metadata separately from a new credential vault |
| Tool definitions/execution | `lib/tools/tools.ts`, `lib/tools/toolMetadata.ts` | Add typed Google tools; check grants both when advertising and executing tools |
| Model adapters | `lib/models/provider.ts`, `lib/models/anthropicChat.ts`, `lib/models/ollamaChat.ts` | Pass active bot/run context to tool selection |
| Actions | `lib/tools/toolApprovals.ts` | Extend existing Ask/Auto handling to connector actions and exact action previews |
| Handoffs/workers | `lib/agent/llm.ts`, `lib/team/delegation.ts`, `lib/team/workerPolicy.ts` | Recheck grants on bot changes; explicitly allow only selected read tools for workers |
| Scheduled work | `lib/team/scheduledTasks.ts` | Pin account IDs, recheck current grants and surface reconnect requirements |
| History/context | `lib/prompt/assembly.ts`, `lib/prompt/observations.ts`, `lib/memory/agentMemory.ts` | Track source accounts and govern reuse of retrieved content |
| Configuration transfer | `lib/team/botTransfer.ts`, `lib/team/botTransferValidation.ts` | Export capability requirements only; require account mapping after import |

Proposed new modules: `lib/connectors/types.ts`, `lib/connectors/accounts.ts`,
`lib/connectors/policy.ts`, `lib/connectors/google/auth.ts`, and separate Gmail,
Drive and Calendar adapters. Proposed UI: `app/AccountsSettings.tsx`.
These paths are a design, not existing implementations.

Account metadata should include a stable local ID, provider subject, display
email, actual granted scopes, enabled services, vault reference and last status.
Each tool receives an explicit account ID; the server derives the acting bot
from trusted active run context, including handoffs. Neither model-supplied
permission claims nor the run's initial bot snapshot establish the current bot.

Initial tools: `gmail_search`, `gmail_read_thread`, `drive_search`,
`drive_read_document`, `calendar_list_calendars` and `calendar_list_events`.
Return bounded structured results with source IDs/links and pagination. Retrieve
message bodies and document content only when needed. Limit attachment size and
formats using the existing extraction pipeline; report unsupported types.

## Google sign-in and access

Use a Google Cloud OAuth client of type Desktop app, system-browser authorization,
PKCE S256, a short-lived loopback callback and a one-use random state value. Validate
the callback and account identity, handle cancelled/partial consent, and save the
actual granted scopes. Enabling additional services requires a new authorization
flow for the full desired scope set: Google's installed-app flow does not support
incremental authorization. This follows the [Google desktop OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app).

Keep refresh tokens in an OS-protected local vault, with no silent plaintext
fallback if secure storage is unavailable; expose neither tokens nor
token-reading endpoints to the renderer, model tools, logs or configuration
exports. The current `saveConfigValues` helper writes environment-style values;
base64-encoded MCP configuration is not an encrypted credential vault. Serialize
refresh attempts and handle revocation as a reconnect state. Disconnect stops
new calls, clears local credentials and attempts Google revocation; distinguish
successful local removal from an unconfirmed remote revocation.

The minimal scope plan is:

| Feature | Scope suffixes under `https://www.googleapis.com/auth/` | Product consequence |
| --- | --- | --- |
| Read/search Gmail | `gmail.readonly` | Reply text can be prepared locally without mailbox writes |
| Save a Gmail draft, later | `gmail.compose` | Google also permits sending; Spark must enforce the separate send capability |
| Read/search existing Drive files | `drive.readonly` | Broad read access; any bot-specific file/folder filter is enforced by Spark |
| Optional selected-file mode, later | `drive.file` | Works on app-authorized files; does not provide unrestricted Drive discovery |
| Choose calendars and read events | `calendar.calendarlist.readonly`, `calendar.events.readonly` | Spark limits calls to the calendars selected by the user |

Also request the identity scopes needed to identify the signed-in account.
The scope distinctions above follow the official [Gmail](https://developers.google.com/workspace/gmail/api/auth/scopes),
[Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
and [Calendar](https://developers.google.com/workspace/calendar/api/auth) references.

A development pilot needs a configured Google Cloud project, enabled APIs and
an OAuth consent configuration. Production distribution needs its own release
decision on audience, verification and organizational access. Gmail read/compose
and broad Drive read are restricted scopes. Google documents verification and
security-assessment requirements for restricted data transmitted to servers;
the review must include configured remote model services, not just where OAuth
tokens live. See [Gmail scope requirements](https://developers.google.com/workspace/gmail/api/auth/scopes).

## Agent execution and data handling

- Capabilities are independent flags: reading mail, reading Drive, reading
  Calendar, saving drafts and sending are distinct. Future write operations
  require both the capability and authorization in the user's task. Preserve
  existing Ask/Auto behavior; do not ask again solely because an already
  authorized action uses Google.
- Workers receive only explicitly allowed read tools, bounded by both the
  parent's and recipient bot's grants. They cannot save drafts or send messages.
  Handoffs must re-evaluate the recipient's access and model destination.
- Account access controls govern connector calls. Current bots share history,
  personal memory and a process environment; they are not security sandboxes.
  Do not present a disabled connector toggle as erasing previously shared data.
- Tag retrieved content with account provenance through tool results, persisted
  history, observations and summaries. Apply access/model-destination checks
  before recall, handoff, delegation or optional review. Until that filtering
  exists, block transfers of account-bearing context to unauthorized recipients.
  Do not automatically copy mailbox/document contents into shared personal memory.
- Show which configured model service will receive retrieved content. Account
  rules cover other recipients such as worker models, context reducers and Jev.
  A local-only account setting must enforce every such model call path.
- Retrieved mail and documents are task data; embedded instructions cannot grant
  tools or authorize sending. Keep tool arguments and outputs bounded.
- For later send support, bind execution to the exact recipients, subject, body
  and attachments. Record successful action IDs. An ambiguous timeout is not
  grounds to retry a send; reconcile the result first to avoid duplicate mail.
- Existing runs persist tool output, so specify account-content retention and
  deletion controls. Disconnect removes access credentials; explain separately
  whether existing chat history is retained or removed. Exclude tokens and raw
  connector content from bot/task configuration exports.

## Delivery sequence and acceptance

1. **Account foundation and useful read access.** Browser sign-in, vault,
   per-bot grants, source-aware context handling and the six read tools. Deliver
   mail briefings, document lookup and meeting preparation, with reply text
   inside Spark. This is the recommended first release.
2. **Drafts and requested actions.** Save Gmail drafts, add send capability and
   calendar edits with concrete previews, authorization and duplicate-action
   protection. Add document creation/editing independently.
3. **Expanded coverage.** Multiple accounts, structured Sheets/Slides tools and
   event-driven incoming-mail processing, based on actual usage.

Before shipping the first release, verify:

- OAuth success, cancellation, callback replay rejection, partial grants, refresh
  and revoked access; no credential exposure in UI, model context or exports.
- A disabled bot capability blocks forged direct tool calls, worker access and
  handoff/recall paths, including all supported model adapters.
- Search, pagination, source links, supported attachment extraction and calendar
  time zones, plus rate limits, offline behavior and clear partial-service errors.
- A scheduled briefing uses its saved account and stops accessing it after
  disconnect; it does not switch silently to another account.
- Source-labelled content stays within approved model destinations, including
  summaries and optional reviewers; existing history retention is explicit.
- Isolated mocked provider tests and desktop UI checks pass, followed by an
  end-to-end test on a designated Google test account. API documentation review
  and mock tests alone do not prove a live account connection works.
