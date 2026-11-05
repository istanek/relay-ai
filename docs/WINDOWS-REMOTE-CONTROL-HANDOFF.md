# Windows handoff: Grok / Relay remote task bridge

The feature is isolated on `codex/grok-relay-bridge` in the commit titled
**Add opt-in remote task bridge and per-task model profiles**. It has no dependency
on a particular release number, the separate Mac app-name fix, or the independent
Spectre-supervision branch. Package versions and release notes are not changed.

Mac validation and its exact scope are recorded in
[REMOTE-CONTROL-VALIDATION-2026-11-05.md](REMOTE-CONTROL-VALIDATION-2026-11-05.md).

## Take it onto a newer Windows checkout

First finish/commit your current Windows work. In your existing development branch:

```sh
git fetch origin codex/grok-relay-bridge
git log -1 --oneline origin/codex/grok-relay-bridge
git cherry-pick origin/codex/grok-relay-bridge
```

The branch initially contains one feature commit above main checkpoint
`15faf3880f50d9f2614a87e3e221053aa4a6ddb3`. If it has moved later, choose the commit
with the title above explicitly instead of blindly taking an unrelated tip.
Do not reset to the old Mac release, downgrade package.json, copy a complete source
folder over your newer checkout, or cherry-pick the earlier Mac release history.

If the feature has already been merged into your branch, do not apply it again.
Git may adapt the patch cleanly to a later version; passing on Mac is not a claim
that every future conflict or Windows-specific issue is already resolved.

## Likely conflict points

- `lib/runs.ts`: keep the newer lifecycle logic and wrap run creation in the
  persisted per-conversation policy; use the policy-selected bot model only for
  remote work. Keep normal Stop ownership/cancellation behavior.
- `lib/execution.ts`: the remote policy must surround the entire execution,
  including delegated work and auxiliary calls, and survive explicit Continue.
- `lib/taskUsageContext.ts`: check endpoint/model/origin before model admission
  and dispatch; remote model requests must reject redirects.
- `lib/bots.ts`: apply task-local model overrides when reading a bot; never save
  those overrides back to global bot profiles.
- `lib/harnessSettings.ts`, `lib/typesafe.ts`: retain current settings fields and
  keep unapproved Jev calls disabled for remote profiles. Reduction uses the
  task's primary model, not a separately configured cloud reducer.
- `instrumentation.ts`: start the optional bridge only in the real Node runtime,
  after config recovery, outside production builds and outside Portable Fixer.
- `app/AgentSettings.tsx`: keep current tabs and newer UI fixes. Add Remote control
  with its own save, persistent draft and unsaved-close handling.
- `lib/httpPerimeter.ts`: add only the desktop-authenticated settings endpoint.
  Do not expose the desktop server or relax its session/Host/Origin checks. The
  MCP service has a separate loopback listener and dedicated hashed credential.

New implementation files use Node HTTP, SQLite, async context, existing SDK/Zod
dependencies and browser React APIs. There are no PowerShell, launchctl, platform
shell commands, hard-coded user paths or new dependencies in the runtime patch.
The stdio adapter accepts Windows credential files; protect them with an owner ACL.

## Validate on native Windows

1. Install the dependencies for your newer branch with `npm ci` if necessary.
   Run `npm run typecheck`, `npm run lint` and `npm test`. Focused integration:
   `npm test -- remote-control`.
2. Build and run the UI check:

   ```powershell
   $env:SPARK_BUILD_DIR = '.next-grok'
   npm run build
   npm run test:ui -- --build-dir=.next-grok remote-control
   ```

3. Inspect `tests/.tmp/ui-remote-control/proof.json` and `settings.png`. This check
   creates a fresh test profile, mock model server and real loopback MCP listener.
   It exercises settings, task execution, drafts, disable and persisted reload.
4. Using your normal model server and a separate project, try a local-only task,
   a hybrid profile with a different reviewer, Stop during delegation and Continue
   after restarting Relay. Confirm ordinary chats retain their model choices.
5. Set up an authenticated HTTPS route and the Grok command adapter as described
   in [REMOTE-CONTROL.md](REMOTE-CONTROL.md). Verify real mobile-to-Windows task
   submission and result retrieval before calling the Grok integration ready.

Preserve failure evidence. Never bypass Host/Origin, credential checks, model
policy, Stop or verification to make an integration test green. Public deployment
and a live Grok account connection are separate setup steps, not performed by
installing/cherry-picking the patch.
