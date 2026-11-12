# Built-in browser: the tool's schema size and the case for `steps`, 2026-11-11

Moved from [docs/BROWSER.md](../BROWSER.md) on 2026-11-12, text unchanged; that document now describes only what the
`browser` tool does.

These two passages of the section "The `browser` tool (server)" carried the figures of 2026-11-10 and 2026-11-11: how
many bytes the tool's schema took before and after a call became a list of actions (`steps`) and an element could be
named by a CSS `selector`, and the measurement that led to `steps`. The measurement itself is finding D1 of
[HARNESS-AUDIT-2026-11-11.md](HARNESS-AUDIT-2026-11-11.md). The older measurements of the tool's cost, on 16k and 32k
windows, are in [BROWSER-VALIDATION-2026-10-02.md](BROWSER-VALIDATION-2026-10-02.md). The passages are quoted whole, so
they also carry statements that were already out of date when they moved (the error text names the application by an
earlier name); the living document and the code are current.

## Availability: the schema's size

- **Availability.** The tool is in the catalog right after `fetch_page`
  (2,194 bytes of schema since 2026-11-11, when `steps` and `selector` came;
  1,433 bytes and about 478 estimated tokens before; one tool with an `action`
  enum). A first version repeated every field's bounds inside `steps` and took
  2,553 bytes: a 14,336-token window with an 8 KiB request then had 291 tokens
  left for its answer, under the 384 that `tests/head-memory-budget.test.mjs`
  holds. The schema is at that edge now, so the next field added to this tool
  has to take its bytes from somewhere. The schema is `lib/integrations/browserSchema.ts`, which imports nothing that
  reaches back to the catalog; `lib/tools/tools.ts` loads the runner on the first
  call, because `lib/integrations/browserTool.ts` reaches the local model modules and they
  reach the catalog (`lib/models/localWindowMinimum.ts`).
  `availableTools` offers it only when the bridge is version 1, so it is
  absent under `npm run dev`, `app:dev` and in node tests, and the catalog is
  the same there as before. Main installs the bridge before the server starts,
  so availability never changes within a process. A direct call without the
  bridge fails with "The built-in browser runs only inside the RTX SPARK AI
  desktop app…". Its own tool group, **Browser**, keeps the existing groups
  unchanged. The stage label is "Using the browser" with a globe icon.

## Several actions in one call: the measurement

- **Several actions in one call.** A call is a list of actions, and a call with
  one `action` is the list of one. `steps` holds up to 12 actions, each with
  the fields a single action takes (`lib/integrations/browserSchema.ts` builds both from one
  list). In the catalog a step's fields carry their names and types only; what
  each means and its bounds are said once, on the call's own fields, and the
  runner holds every step to them with the validator every tool call goes
  through (`lib/harness/arguments.ts`). Every step is checked before any runs. They run in order through the
  same path as a single action, so policy, approvals and the log line
  (`browser.action`, with `step` and `of`) are per action. The sequence ends at
  the first step that fails, and at a step after which the model has to look
  first: text that did not appear, a request that went to an external site or
  was held back. `screenshot` and `close` can only be the last step. The reply
  is one: `steps` with a line per step, `notRun` when it ended early, and the
  last step's reply put into words against the page the model saw before the
  call (each action returns a finding; `render` words it once, `sequence` folds
  a call's findings into one). So three clicks report the net change of all
  three, and a call that loaded a page reports the whole page. A failed step's
  error says which step it was and that the steps before it ran. Measured on
  four ABYSS runs of 2026-11-10: 425 of 732 rounds were a single browser action
  (docs/reports/HARNESS-AUDIT-2026-11-11.md, D1). Everything that reads a
  recorded call asks `browserCallSteps` (`lib/integrations/browserTypes.ts`) what it did:
  the run's evidence, the worker's handback, learning, and the untrusted-content
  pause, which looks at every `open` of a call.
