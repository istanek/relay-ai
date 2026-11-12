# Google Workspace accounts

Available in RTX Spark AI **1.0.2**, released for internal Windows testing on
2026-09-21. This is the first read-only implementation. Update an older desktop
installation to 1.0.2; existing 1.0.1 executables do not gain the feature automatically.

## Connect an account

Open **Settings > Accounts and MCP**. Google account controls appear above the
existing MCP servers. The MCP connection behavior remains available as before.

For this first version, supply your own Google Cloud OAuth Desktop client:

1. In your Google Cloud project, enable Gmail API, Google Drive API and/or Google
   Calendar API for the services you intend to use.
2. Configure the OAuth consent screen and audience. Add your account as a test
   user if the OAuth app is in testing.
3. Create an OAuth client with application type **Desktop app**. Copy its client
   ID and client secret, if provided, into **Google connection setup** and save.
4. Select services and tick the access allowed for each bot. No bot is granted
   access automatically. Choose **Connect Google Workspace** and complete Google
   sign-in in the system browser. Keep Spark open until the connection completes.
5. Review the connected address and service permissions. Use **Test connection**
   to check the enabled APIs without reading message or document bodies.

**Connected** confirms account sign-in, not access for every bot. If **Bot access**
shows **No bots selected**, select **Gmail** in the **Spark** row (or the desired
bot/service), then click **Save access**. The upper service checkboxes alone do
not grant access. A disabled Save button means there are no changed selections,
additional Google consent is needed, or another account action is in progress.
An empty MCP list does not mean this built-in Google connection is missing.

The account uses Google's desktop OAuth flow with PKCE and a one-use local
callback. Passwords stay on Google's sign-in page. OS-protected credential storage
is available in the desktop main process; a standalone browser development server
does not provide this bridge and shows an explanatory setup state. See Google's
[desktop authorization](https://developers.google.com/identity/protocols/oauth2/native-app)
and [consent configuration](https://developers.google.com/workspace/guides/configure-oauth-consent) guides.

One Google account is supported. Use **Reconnect** when access expires or when
adding service permissions. A reconnect must authenticate the same Google user.
**Disconnect** removes local credentials immediately and attempts revocation;
if Google cannot be reached, the result explicitly says remote revocation was
not confirmed. Existing chat history is retained.

## What agents can do

| Service | Agent tools | Current limits |
| --- | --- | --- |
| Account discovery | `google_list_accounts` | Only accounts/services allowed for the active bot |
| Gmail | `gmail_search`, `gmail_read_messages`, `gmail_read_thread`, `gmail_read_attachment` | Search metadata, then bounded message or thread content; attachments are listed with a `partId` and read one at a time on request (PDF, DOCX, text, images); no read-state changes |
| Drive | `drive_search`, `drive_read_document` | Searches files; reads native Google Docs, Sheets (first sheet, as CSV) and Slides (their text), and uploaded PDF, DOCX and plain text |
| Calendar | `calendar_list_calendars`, `calendar_list_events` | Lists calendars and reads allowed events, defaulting to the primary calendar |

Results include source links, pagination and explicit truncation indicators.
Document text is limited to 60,000 characters and thread reads to 20 messages
within a shared text budget. Long or unsupported documents are not silently
presented as complete. PDF and DOCX files and mail attachments are read whole, up
to 10 MB, by the same reader as composer uploads; a scanned PDF with no text layer
comes back as its first five pages rendered as pictures. Pictures, including image
attachments, are decoded and scaled to at most 1536 pixels a side like every other
picture an agent is shown; a model that does not take images is told it cannot read
them (an image attachment is then not downloaded at all). A spreadsheet is exported
as CSV, which Google limits to its first sheet; the result says so. Other formats
(spreadsheets and archives attached to mail, Drawings, shortcuts) are refused
before any bytes are downloaded. `gmail_read_attachment` is a new tool in the
Google accounts group: a bot with every tool has it, while a bot whose toolset
was saved as an explicit list keeps that list until the tool is added in its
Bot settings. A new read permission is not granted silently, and such a bot's Gmail
results say its attachments cannot be read instead of naming a tool it does not have.
Calendar requests require an explicit time zone and a range of at most 366 days.

Example requests:

- "Summarize unread messages from this week and identify replies I need to write."
- "Find the project document mentioned in this thread and draft a reply here."
- "Prepare me for tomorrow's meetings using my calendar and relevant email."

The first version only reads Google data. Replies are prepared as text in Spark;
creating Gmail drafts, sending mail and editing Google files/events are later
phases. The connector requests `gmail.readonly`, `drive.readonly` and Calendar
list/event read scopes for the selected services. These are account-level Google
permissions; bot grants narrow their use inside Spark. See the official
[Gmail](https://developers.google.com/workspace/gmail/api/auth/scopes),
[Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
and [Calendar](https://developers.google.com/workspace/calendar/api/auth) scope references.

## Bots, scheduled tasks and retained data

Account grants are stored separately from bot profiles. They are checked when
tools are advertised, before execution and again before results are accepted.
Changing a bot's personality does not grant account access. Workers receive the
intersection of their own and their parent's access, including after Continue.
Handoffs recheck the recipient's access to account-derived conversation context.

The selected bot's model service receives the retrieved content. Workspace
content remains in the conversation database, including observations and
extractive summaries. Account-bearing conversations are not sent to the optional
Jev reviewer or auxiliary summarizer, and do not generate automatic personal
memory. Their task journals contain only run metadata, with a link back to the
conversation. The model cannot save these conversations into the shared profile
or personal memory through those tools.

Source-account provenance covers the whole conversation and its derived answers.
After access is removed, the model cannot continue or recall that conversation
without the required grants. The user can still view/delete the saved chat.
Restoring a disabled service or bot grant on the same connection restores access.
Disconnecting and making a new connection creates a new account ID: start a new
chat and re-save related schedules. This prevents silently redirecting old work
to a replacement account.

Scheduled tasks capture currently available Google account IDs when created or
saved. Re-save an older task after connecting Google. Imported tasks have no
Google account access until explicitly saved on the destination. Schedules still
require the app and computer to be running. There is no incoming-mail background
service or operating-system wake-up support.

These are application access controls. Bots and command tools run in the same
user environment; the application does not provide separate operating-system
security sandboxes. There is no advertised local-only model mode for Google
accounts in this version.

## Implementation and validation

- `lib/integrations/googleWorkspace.ts`: account settings, OAuth lifecycle, token refresh,
  revocation and restricted Google API requests.
- `lib/integrations/googleCredentialStore.ts`, `electron/main.js`: encrypted credential storage
  and system-browser authorization, without renderer token access.
- `lib/integrations/googleWorkspaceTools.ts`: six bounded read adapters.
- `lib/integrations/googleWorkspacePolicy.ts`: active-bot grants, conversation provenance,
  worker intersections and account bindings for schedules.
- `app/AccountsSettings.tsx`, `app/api/accounts/route.ts`: account configuration,
  service/bot access, connection checks and lifecycle controls.

Tests use temporary databases, fake credentials, mocked Google responses and
isolated app profiles. A real Google sign-in requires a configured OAuth client
and the account owner's browser consent. Public distribution also needs review
of Google's requirements for the selected scopes and remote-model data flow;
successful local tests do not establish OAuth app verification or enterprise
administrator approval.

Validation for this implementation: the OAuth, API-adapter, route and permission
tests passed; the release's full suite passed 311 tests. TypeScript and an isolated
production build passed. Native Windows Electron verified real OS encryption,
encrypted credential persistence and account API access. UI tests covered setup,
sign-in states, grant changes, errors, reconnect and disconnect, with light/dark
and narrow-window captures. Google services were mocked; no real mailbox was
read or modified. No new architecture-specific native dependency was added;
native Windows ARM64 execution still requires an ARM64 host.
