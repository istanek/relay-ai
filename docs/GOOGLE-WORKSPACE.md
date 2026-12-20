# Google Workspace accounts

Relay AI can connect one Google account and let chosen bots read its Gmail, Drive and Calendar. Access is read-only:
no tool sends mail, creates a draft or changes a file or an event. This document covers setup, the tools, the access
rules and where the code is.

The broader design this implements a first part of is in
[GOOGLE-WORKSPACE-PROPOSAL-2026-09-21.md](reports/GOOGLE-WORKSPACE-PROPOSAL-2026-09-21.md); the validation of the
first implementation is in
[GOOGLE-WORKSPACE-VALIDATION-2026-09-21.md](reports/GOOGLE-WORKSPACE-VALIDATION-2026-09-21.md).

## Connect an account

Open **Settings > Google Workspace**. The MCP servers have a section of their own, **MCP servers**; an empty MCP list says
nothing about this built-in Google connection.

You supply your own Google Cloud OAuth client:

1. In your Google Cloud project, enable the Gmail API, the Google Drive API and the Google Calendar API for the
   services you intend to use.
2. Configure the OAuth consent screen and audience. Add your account as a test user if the OAuth app is in testing.
3. Create an OAuth client with application type **Desktop app**. In the section, open **Set up your Google
   connection** (named **Google connection setup** once a client is saved; it does not open by itself), copy the
   client ID into it, and the client secret if one is provided, and choose **Save Google setup**.
4. Select the services and tick the access each bot may have. No bot is granted access automatically. Choose
   **Connect Google Workspace** and complete the sign-in in the system browser. Keep Relay AI open until the
   connection completes; a sign-in that is not finished within five minutes expires.
5. Review the connected address and the service permissions. **Test connection** makes one minimal request per
   enabled service and reads no message or document body.

**Connected** confirms the account sign-in, not access for every bot. If **Bot access** shows **No bots selected**,
tick the service in the row of the bot that should have it (for example **Gmail** in the row of the bot Spark),
then choose **Save access**. The service checkboxes at the top alone do not grant a bot access. A disabled Save
button means that nothing was changed, that additional Google consent is needed, or that another account action is
in progress.

The sign-in is Google's desktop OAuth flow with PKCE: the app listens on a loopback port for one callback, checks its
state value and closes the listener before it exchanges the code. Passwords stay on Google's sign-in page. Tokens
and the client secret are encrypted with the operating system's secret store in the desktop main process and never
reach the renderer. A development server opened in an ordinary browser has no such store and shows a setup state
instead. See Google's [desktop authorization](https://developers.google.com/identity/protocols/oauth2/native-app) and
[consent configuration](https://developers.google.com/workspace/guides/configure-oauth-consent) guides.

One Google account is supported. Use **Reconnect** when access expires or to add a service; a reconnect must sign in
the same Google user. **Disconnect** removes the local credentials at once and then asks Google to revoke the token;
if Google cannot be reached, the result says that revocation was not confirmed. Chat history is kept.

## What agents can do

| Service | Agent tools | Limits |
| --- | --- | --- |
| Account discovery | `google_list_accounts` | Lists only the accounts and services allowed for the active bot. Returns no credentials. |
| Gmail | `gmail_search`, `gmail_read_messages`, `gmail_read_thread`, `gmail_read_attachment` | Search returns metadata and snippets, at most 20 per page. Up to 10 selected messages or one thread are read as bounded text. Attachments are listed with a `partId` and read one at a time (PDF, DOCX, text, images). Nothing is marked read. |
| Drive | `drive_search`, `drive_read_document` | Searches file names and text for a literal phrase. Reads native Google Docs, Slides (their text) and Sheets (the first sheet, as CSV), and uploaded PDF, DOCX and plain text files. |
| Calendar | `calendar_list_calendars`, `calendar_list_events` | Lists calendars and reads the events of calendars enabled for the account, the primary calendar by default. An account is connected with its primary calendar and Settings offers no choice of calendars; a request for another one is refused, and the refusal says which calendars are read. |

That is nine tools. A tool is offered to a bot only while an account grants that bot the tool's service, so a bot
without access does not see the tools at all.

Results carry source links, page tokens and explicit truncation flags:

- Document text is cut at 60,000 characters. A thread read returns at most 20 messages within the same total, and
  `gmail_read_messages` returns up to 3,000 characters per message. A cut result says so; it is never presented as
  complete.
- PDF and DOCX files and mail attachments are read whole, up to 10 MB, by the reader that composer uploads use. A
  scanned PDF without a text layer comes back as its first five pages rendered as pictures.
- Pictures, including image attachments, are decoded and scaled to at most 1536 pixels a side, like every other
  picture an agent is shown. A model that does not take images is told it cannot read them, and an image attachment
  is then not downloaded.
- A spreadsheet is exported as CSV, which Google limits to its first sheet; the result says so.
- Other formats (spreadsheets and archives attached to mail, Drawings, shortcuts) are refused before any bytes are
  downloaded.
- Mail and calendar time ranges need RFC 3339 timestamps with an explicit time zone and span at most 366 days.

A bot whose toolset was saved as an explicit list keeps that list: it gets `gmail_read_attachment` only when the
tool is added in its Bot settings. Until then its Gmail results say that attachments cannot be read, instead of
naming a tool the bot does not have.

Example requests:

- "Summarize unread messages from this week and identify replies I need to write."
- "Find the project document mentioned in this thread and draft a reply here."
- "Prepare me for tomorrow's meetings using my calendar and relevant email."

Replies are prepared as text in the chat. The connection requests the `gmail.readonly` and `drive.readonly` scopes
and the Calendar list and event read scopes, for the selected services only, plus `openid` and `email` to identify
the account. These are account-level Google permissions; bot grants narrow their use inside Relay AI. See the
official [Gmail](https://developers.google.com/workspace/gmail/api/auth/scopes),
[Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and
[Calendar](https://developers.google.com/workspace/calendar/api/auth) scope references.

## Access rules

`lib/integrations/googleWorkspacePolicy.ts` decides who may read what. It is one of the security-sensitive modules
named in [AGENTS.md](../AGENTS.md): what it allows changes only with the owner's sign-off.

A bot may use a service of an account (`permits`) only when all of these hold:

1. The account's status is `connected`.
2. The service is among the account's enabled services.
3. Google granted every OAuth scope the service needs.
4. If the run is bound to a list of account IDs (a scheduled task or a delegated worker, below), the account is in
   that list.
5. The acting bot has a grant for that service on that account, **and so does every parent bot** of the run: the
   bots whose runs delegated this work, and the parents recorded with the Google data already in the conversation.

The same rule is applied at four points:

- **When tools are offered.** `googleAccountsForBot` lists what the rule allows; the tool catalog and
  `google_list_accounts` show nothing else.
- **Before a call.** `assertGoogleToolAccess` requires the call to come from the current run of that conversation
  and bot, and the account and service to be permitted.
- **After the call, before the result is accepted.** The same check runs again, so a grant removed while the request
  was in flight discards the result. `recordGoogleSource` then marks the conversation as containing data of that
  account and service.
- **Whenever a marked conversation is used.** `assertGoogleConversationAccess` requires every recorded source to be
  permitted still. It runs at the start of every run, before every tool call of any kind, when a handoff changes the
  active bot, and before a conversation's content is copied to a worker, back to its parent, into a routed
  conversation or out of history recall. A bot that fails it gets an error telling the user to restore access or
  start a new conversation; the user can still view and delete the chat.

What follows from these rules:

- **Workers.** A delegated worker's conversation is bound to the accounts its parent could use at that moment, and
  the parent chain is saved with it (`bindGoogleWorkerConversation`), so the worker has the intersection of its own
  and its parents' access, also after Continue.
- **Schedules.** A scheduled task stores the account IDs available to its bot when the task is created or saved
  (`pinGoogleTaskAccounts`), and each of its runs is bound to that list. A task with no stored list (one saved
  before an account was connected, or an imported one) has no Google access until it is saved again.
- **Provenance.** The mark covers the whole conversation, including summaries and answers derived from it, and is
  carried into every conversation that receives its content (`inheritGoogleSources`).
- **History search.** Conversations a bot may not recall are excluded before results are paged, so hidden data does
  not affect counts or offsets (`googleHistoryExclusions`).
- **Reconnecting.** Restoring a disabled service or bot grant on the same connection restores access. Disconnecting
  and connecting again creates a new account ID: older conversations and schedules stay bound to the old one, so
  start a new chat and save the schedules again. Old work is never redirected to a replacement account silently.

A second, independent boundary is in `googleApiRequest` (`lib/integrations/googleWorkspace.ts`), through which every
tool request goes: only `GET` without a body; only the Gmail message, thread and attachment paths, the Drive file,
export and download paths, and the Calendar list and event paths on Google's API hosts; no path that ends in a
modifying verb such as `send`, `modify` or `trash`; no token or method override in the query; and, for events, only
a calendar enabled for the account. It rechecks the account's status, service and scopes before and after each
network step.

## Retained data

The model service of the selected bot receives what a tool returns. That content stays in the conversation
database, including observations and extractive summaries. For a conversation that contains Google data:

- it is not sent to the optional Jev reviewer or to the auxiliary summarizer;
- no automatic personal memory or learned procedure is produced from it, and the `memory` and `user_profile` tools
  refuse to save from it;
- semantic memory recall is off for it;
- its task journal and Obsidian export contain run metadata and a link back to the conversation, not the content.

Schedules still need the app and the computer to be running. There is no background service that watches incoming
mail and no operating-system wake-up.

These are application access controls. Bots and command tools run in the same user environment; the application does
not put each bot in a separate operating-system sandbox. There is no mode that restricts Google data to local
models: the content goes to whichever model service the bot uses.

## Where the code is

- `lib/integrations/googleWorkspace.ts`: account settings, the OAuth flow, token refresh, revocation and the
  restricted Google API request.
- `lib/integrations/googleCredentialStore.ts`, `electron/main.js`: encrypted credential storage and opening the
  system browser, with no token access from the renderer.
- `lib/integrations/googleWorkspaceTools.ts`: the eight bounded read tools for Gmail, Drive and Calendar.
  `google_list_accounts`, the ninth tool of the group, is defined with the general tools in `lib/tools/tools.ts`.
- `lib/integrations/googleWorkspacePolicy.ts`: bot grants, conversation provenance, worker intersections and the
  account bindings of schedules.
- `lib/integrations/googleWorkspaceErrors.ts`, `lib/integrations/googleObservation.ts`: the wording of Google API
  failures, and the shortened form of Gmail results that keeps message IDs and page tokens when context is packed.
- `app/AccountsSettings.tsx`, `app/api/accounts/route.ts`: account configuration, service and bot access, the
  connection test and the lifecycle controls.

Tests (`tests/google-*.test.mjs`) use temporary databases, fake credentials and mocked Google responses; none
contacts Google. A real sign-in needs a configured OAuth client and the account owner's consent in the browser.
Distribution beyond your own account also needs Google's review of the requested scopes and of the data flow to a
remote model; passing local tests establishes neither OAuth app verification nor an administrator's approval.
