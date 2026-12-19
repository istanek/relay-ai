# Shared project knowledge

Shared project knowledge is an explicit, user-managed layer above each bot's
private memory: short notes that every bot working in the same folder may be
given. It is not automatic publication of everything a bot has learned.

## Use it

Open a bot's settings (**Chat options → Agent settings**), then **Memory → Shared project
knowledge**, or **Settings → Identity & memory → Shared project knowledge**.
Add a short title and a project convention, then select **Add project note**.
Every bot working in that folder may retrieve the note on its next task.

Alternatively, choose **Share with project** on an existing bot workspace note.
Global personal notes cannot be shared this way. The source note remains in the
bot's own memory. The shared copy is an explicit snapshot, not a live mirror;
later changes to the original are not silently published.

For example, share a site's name, accent color, file layout or agreed build
command. Keep credentials in Connections. Notes are project context, not
permissions to execute commands or bypass approvals.

Editing requires the displayed revision. A conflicting edit preserves the draft
and offers the latest saved text for comparison. Switching between the memory
sections preserves an open project-note draft. Removing a shared note leaves its
private source unchanged. Explicitly forgetting the source note also removes its
shared copy. Automatic learning cannot retire a source note that the user shared,
so it cannot silently delete a user-edited project copy.

## Retrieval and isolation

Storage is local SQLite in the user's existing Relay profile. Workspace identity
resolves existing symbolic-link/junction aliases and normalizes Windows casing.
Notes never become global or cross-device knowledge. Bot-private notes continue
to be scoped to their original bot.

Up to four shared project conventions participate in local selection, including
when a Czech request has no exact terms in common with an English note. They are
packed as complete records within the existing 3,800-character changed-memory
budget, before private changed notes. Relevant content and available space still
bound what is supplied; saving a note is not a guarantee of model compliance.
Optional semantic reranking uses the existing per-bot opt-in and configured model.
Sharing itself does not add a model call.

Agents can explicitly read or filter the current workspace's shared notes with
`memory action=list scope=project`, including notes omitted from prompt context.
Ordinary memory lists still return only that bot's private notes, with a separate
count of available shared notes. Shared reads report total and matching counts,
so an empty search is not mistaken for an empty store. Agents cannot write or
forget shared notes through this tool; the user manages them in Settings.

The run's **Memory → Memory supplied to this run** lists shared project context
separately from private notes and procedures. It records supplied context, not
proof that the bot followed it. User changes in Settings are not falsely reported
as notes written by a bot during a run.

Revision-bearing references invalidate stale frozen prompt heads and old memory
portions of run blocks after updates, deletion or a source becoming protected.
Previously written chat replies are still chat history: deleting memory does
not erase a fact already quoted in an answer. Start a new chat when testing recall
after forgetting.

## Provenance, deletion and backups

Shared copies retain source bot, note version and conversation identifiers.
Protected Google-account sources cannot be promoted; a source that subsequently
becomes protected stops appearing in shared recall. Deleting that source chat
cannot make the protected copy public again.

Ordinary chat deletion preserves explicitly shared nonprotected knowledge, with
its conversation link cleared. **Also forget what was learned here**, in the delete
dialog, also removes related shared copies. Choosing to remove a chat from local database backups applies the
same forgetting choice to the selected backup copies. Automatic Obsidian backup,
when enabled, includes a clearly labelled snapshot of shared project knowledge
alongside bot history and procedures. Obsidian snapshots remain independent
exports; deleting a Relay note does not edit previously exported Markdown files.

The `project_knowledge` table stores revisioned current notes. It does
not keep an edit-history archive of old content. Each project has a 100-note
storage bound, with titles up to 100 characters and content up to 800 characters.
The authenticated `/api/project-knowledge` endpoint requires same-origin JSON for
mutations, rejects stale revisions and validates source/version/workspace before
sharing. No agent tool automatically writes to this store.

## Tests

`tests/project-knowledge.test.mjs` covers cross-bot and cross-project isolation,
revision/deletion invalidation, language mismatch, protected sources, source
forgetting, duplicate conflicts, persisted SQLite data, workspace aliases and
the HTTP boundary. `tests/project-knowledge-storage.test.mjs` covers actual
Obsidian files and rewritten SQLite backups. `tests/learning.test.mjs` guards
against automatic retirement deleting explicit user shares.

The measurements made with a real model when the feature was added are in
[MEMORY-EVALUATION-2026-11-02.md](reports/MEMORY-EVALUATION-2026-11-02.md); the feature's status when it was added
is in [SHARED-PROJECT-KNOWLEDGE-VALIDATION-2026-11-02.md](reports/SHARED-PROJECT-KNOWLEDGE-VALIDATION-2026-11-02.md).

## Known limits

- Notes stay on the computer that holds the profile. There is no synchronization between devices; a backend that
  several devices could share is a roadmap item that is not built
  ([REMOTE-LINUX-ROADMAP-2026-10-30.md](reports/REMOTE-LINUX-ROADMAP-2026-10-30.md)).
- A project holds at most 100 notes of at most 800 characters, and at most four of them reach a prompt.
- Only the current text of a note is kept, not its earlier revisions.
- Agents read shared notes but cannot write them; a note is not a permission and does not guarantee that a model
  follows it.
