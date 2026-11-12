# Automatic coding checks

Completion already calls `verify_task` when an agent contract or a supported artifact
needs verification. Coding files now enter that same path even when the model omitted
command checks. Existing contracts stay authoritative; this does not generate new tests
or replace requested acceptance criteria.

`lib/review/projectChecks.ts` inspects the nearest `package.json` inside the task workspace.
It selects existing `typecheck`, `test`, and `build` scripts, skipping explicit
watch/server commands, placeholder tests and commands requesting package installation
or downloads. Missing Node/npm or `node_modules` are reported; verification installs
nothing. Scripts use the installed npm with `--offline --ignore-scripts`, so selected
scripts run but npm pre/post hooks do not. `CI=true` and supported Vitest/Jest flags keep
ordinary test runners out of watch mode. These filters are applicability heuristics,
not a security guarantee or OS sandbox: project scripts still run as the user.

JavaScript gets `node --check`; Python gets isolated `ast.parse` with source encoding
handling. Both parse rather than execute generated source. HTML retains its existing
inline JSON/classic-script checks and, where available, its isolated browser page-load
check. Other languages need project scripts or explicit contract commands; they are
not declared functionally verified merely because a file exists.

The planner selects at most three projects and eight commands, and pins inspected
source/configuration hashes (including absent nearer package manifests). Commands are
bounded individually to 10–60 seconds and collectively to two minutes, additionally
subject to the run's cancellation/time budget. No extra inference request is used.
Unknown process termination stops further checks and preserves existing operation
uncertainty. The existing contract-command limits are unchanged.

Ask mode shows the exact commands, working directories and selected package script
contents before execution. A changed file or configuration invalidates the waiting
approval. Auto retains its existing destructive-command checks, including checking
the selected script body. Configuration is rechecked before execution and before
considering earlier verification current. Transitive dependencies and arbitrary
script behavior are not frozen or sandboxed.

Each command retains exit status, bounded output, timing and cancellation evidence.
`Verification.projectChecks.notes` records missing tools, skipped work and limits;
the ordinary results contain only checks actually attempted. Passing syntax, build
or existing tests proves those checks alone, not every part of the requested behavior.
The model receives each check, its command, useful output and failure/uncertainty
details. Duplicate commands, process bookkeeping and freshness fingerprints remain
in the persisted verification receipt instead of consuming the active prompt. This
keeps small-context retries usable without weakening freshness or acceptance checks.

On Windows, `set_task_contract` parses proposed command checks using PowerShell's
native parser before saving them. Candidate text is JSON on stdin to a fixed
helper; it is never executed or expanded. The helper also checks static bare
command names against built-in commands and the managed/workspace executable PATH,
with module autoload disabled. Declared functions/aliases and explicit future
script paths remain allowed. Invalid syntax or an unknown bare command returns
the check number and diagnostic while the contract is still editable. Coding
delegation and completion repeat this preflight for older saved contracts.
This does not validate a native program's arguments, dynamic invocation, the
contents of a referenced script, or whether a check actually proves its description.
Use structured `browser` checks for visible elements, loaded images and observed
WebGL drawing/animation (see [evidence workflow](JEV-EVIDENCE-WORKFLOW.md)). Other
manual browser behavior belongs in acceptance prose, not a placeholder shell
command. Nested inline/encoded PowerShell invocations are rejected because the
outer shell parse cannot validate native argument quoting or the inner program.
Write PowerShell directly, or use `powershell -File` with an explicit script.
`verify_task` also checks saved commands before execution and records a structured
preflight failure without running or rewriting invalid commands. Commands already run
in PowerShell, and assertions should fail with a nonzero exit code; `expected`
is a substring match on stdout, not an exit-code assertion. Omit it to rely on
exit code zero; an empty value is normalized to omission only for a new command
check. Existing nonempty checks, including a literal `exit 0`, are not weakened.

Completion distinguishes a failed check from missing verification. An unchanged
failed input set receives one recovery opportunity for an actual repair or a
blocker explanation, then ends `needs_review` with the failed-check reason. The
same automatic check is not rerun on every final answer. Changed tracked files,
criteria or project-check inputs allow a new verification; explicit Continue
reruns the saved checks through normal approvals. Fingerprints prevent repetition,
not prove correctness. Frozen acceptance criteria cannot be replaced to turn a
failed test into success, and verification-incomplete prose remains visible.

A recorded top-level missing-command failure ends `needs_review` instead of
dispatching another coding worker to invent a matching executable. Attribution is
deliberately narrow: a simple bare invocation, the same command name in the first
PowerShell diagnostic, and `CommandNotFoundException`. Errors inside an application
or verification script remain eligible for normal repairs. Syntax errors in the
saved command itself are caught by preflight. Neither mechanism changes frozen
criteria or marks a failed check passed. An existing executable, including an
unhelpful wrapper already on PATH, can resolve successfully; availability is not
semantic validation. A legacy task with an invalid frozen checker needs a new task
with valid acceptance checks.

Focused regression coverage: `tests/project-checks.test.mjs`, plus existing approval,
artifact and verification tests, `tests/acceptance-command-syntax.test.mjs` and
`tests/run-loop-completion.test.mjs` and `tests/verification-failure.test.mjs`.
Tests use temporary profiles/files and local programs;
no packages, external providers or paid model calls are required.
