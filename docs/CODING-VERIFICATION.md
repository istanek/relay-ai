# Coding verification: project checks and the command preflight

`verify_task` runs a task's checks in code; the model cannot set a result. What it runs in general, in which order,
and when a result counts as current is described in [HARNESS.md](HARNESS.md), section 9. This document covers what
is specific to code: the checks the harness adds for code files by itself, how a project's own scripts become
checks, the preflight of command checks on Windows, and what a failed check tells the model.

## When code is verified

A passing verification is required to finish when the task has a contract or has produced a deliverable the harness
can check (`verificationRequired` in `lib/agent/runLoopCompletion.ts`). A code file is such a deliverable even when
the model wrote no check for it: `isCodeArtifact` (`lib/review/projectChecks.ts`) recognises source files by
extension and `package.json`. Besides the contract's active checks, `verifyTask` (`lib/review/verification.ts`) then
runs two kinds of checks of its own:

- **Artifact checks** (`independentArtifactChecks`, `lib/review/artifactVerification.ts`). A JSON file must parse.
  In an HTML file, inline JSON must parse and classic inline scripts must compile; they are not executed. In the
  desktop app the page is also loaded in the isolated HTML verifier ([HTTP-PERIMETER.md](HTTP-PERIMETER.md)) and
  must load without errors. An image must decode.
- **Project checks**, described below.

These checks add to the contract; they never replace a requested check and never write a test. For other languages
(TypeScript, Go, Rust and so on) the harness has no check of its own: only a project script or a check in the
contract tests them, and the verification's notes say when no automatic project command ran.

## Project checks

`planProjectChecks` (`lib/review/projectChecks.ts`) builds the plan. It only reads; it runs and installs nothing and
makes no model request.

**How they are found.** For each code deliverable (the first 32) it walks up from the file's folder to the workspace
root and takes the nearest `package.json`, for at most `MAX_PROJECTS` (3) projects. In each project it selects the
scripts named `typecheck`, `test` and `build`. A script is left out, with a note that says why, when:

- it watches or serves (`--watch`, `dev`, `serve`, `start`, `nodemon`, `concurrently`, a bare `vite` or `next`);
- it installs or downloads (`npx`, `uvx`, a package manager's `install`, `ci`, `add`, `exec`, `dlx` or `publish`,
  `pip install`, `curl`, `wget`);
- it is npm's placeholder test (`no test specified`), longer than 2,000 characters or more than one line;
- a command check in the contract already runs the same script;
- Node.js with npm is not available, or the project declares dependencies and has no `node_modules`.

A check that had no runtime says what prepares it (`runtimeNotSetUp` in `lib/tools/missingRuntime.ts`): on Windows
`Node.js with npm is not set up for this app (the ensure_runtime tool prepares it); nothing was installed`, and where
the app installs no runtime (macOS, Linux) that it is not installed on the computer's PATH. The same holds for a
syntax check without Node.js or Python. Both are looked up in the app's own installation, which `ensure_runtime`
records, and on PATH (`findDevelopmentExecutable` in `lib/tools/runtimePaths.ts`). The Node the app itself runs on
is not used for a project's code: it is the app's, of the app's version, and has no npm.

**Which projects.** A project's scripts are run for what the task changed (`projectCheckScope` in
`lib/review/artifactVerification.ts`). A file counts as changed when one of the task's tools recorded writing it (a
file writer, a command or connector with declared outputs, a specialist, a coding worker), or when it was modified
after the task began, which covers what a command wrote without declaring it. A file that a check or `verify_task`'s
`outputs` merely names, and that is older than the task, is an input: the `package.json` of a repository under
review does not make that repository's tests part of the verification. Such a project takes none of the three
places and gets the note `<folder>: existing project scripts not run — this task changed no file of the project`.
A task that changed none of the files its verification names ("check the existing report") is a verification of
what exists: every named file counts and the scripts run as they did.
Two more things stay as they were. Every code file the verification names still gets its syntax check. And a script
that a requirement links by name (`projectChecks`, below) runs whether or not the task changed the project, and
then only the linked scripts run there. The names a contract may link, and the plan pinned at a coding worker's
handback, are discovered without this rule.

A selected script runs as `npm --prefix <project> --ignore-scripts --offline run <name>` with `CI=true`: the script
itself runs, npm's pre and post hooks do not, and npm does not go online. Vitest gets `--run`; Jest and
`react-scripts test` get `--watchAll=false --runInBand`, so a test runner does not stay in watch mode.

Every `.js`, `.mjs` and `.cjs` deliverable also gets `node --check`, and every `.py` and `.pyw` deliverable an
isolated `ast.parse`. Both parse the source and do not execute it.

**How they are named.** A script check is called `Existing project <script>: <folder>`, for example
`Existing project test: .`; a syntax check is called `Syntax only: <path>`. A requirement in the contract links
script checks by these names (`projectChecks`); an unknown name is refused with the list of available ones
(`runContractTool` in `lib/review/taskContractTools.ts`). What a name proves is fixed in code
(`projectCheckRunsBehavior` in `lib/harness/contract.ts`): only `Existing project test: ...` can prove a `behavior`
requirement, because a build or a type check shows that the code compiles, not that it works. A syntax check
proves no requirement.

The refusal of an unknown name also says why the project has no such check and what one is (`projectCheckHelp` in
`lib/review/projectChecks.ts`). It lists up to four of the plan's notes about scripts that were left out, for
example `. / test: not run — project dependencies are missing; nothing was installed` or `.: no existing test,
typecheck or build script was found; no tests were invented`, and then says that a project check is the
`typecheck`, `test` or `build` script of the nearest `package.json`, that only a test proves a behavior, and that
it can be linked once the script exists, Node.js with npm is set up and the dependencies are installed. A coding
coordinator is also told that the scripts are looked for again at each worker handback. Until 2026-12-18 the
refusal ended `available: none in this workspace yet`. For a behavior that is not a page's, a project test is the
only proof a coding coordinator has, and nothing said what would make one, so such a task ended for review.

What this does not give: a project that has no `package.json` (a Python project, for example) still has no project
test, and in a coding task its behavior requirements cannot be proven. A test script that needs longer than the
automatic limit (below) proves nothing either.

**Limits.** At most `MAX_CHECKS` (8) commands per verification. A syntax check has 10 seconds, `typecheck` and
`test` 45 seconds, `build` 60 seconds, and all of them together `MAX_TOTAL_MS` (two minutes); Stop cancels them.
When a command's process cannot be confirmed to have ended, no further check starts.

A project script that reaches its limit is not a failed check. The limit belongs to the automatic check, not to the
project: a suite that needs six minutes has not failed after 45 seconds, and nothing the task does makes it faster.
The script is listed first among the notes as `<name>: not finished — stopped at the automatic limit of N s`, its
stage shows a warning, and it proves nothing, so a requirement that links it stays unproven. A model that needs the
result runs the script itself (`run_command` with a `timeout_seconds` that fits, up to ten minutes). Still failures:
a script that ends with an error, a syntax check that reaches its limit and a command whose end cannot be confirmed.

**Pinned inputs.** The plan records the SHA-256 and size of everything it looked at: the code files, every
`package.json` location on the way up (including the ones that do not exist), lock files, `tsconfig.json`, `.npmrc`
and a script file that a selected script names directly. `assertProjectCheckInputs` compares them before
verification starts, before each command and after the last one. A difference fails the verification with
`Code or project-check configuration changed after the check plan was prepared`. Transitive dependencies and what a
script does at run time are not pinned.

**Approval.** The plan is prepared before any approval is asked, so what the user approves is what runs. In Ask
mode the card shows each command, its working folder and the body of the selected script. In Auto mode the
destructive-command rules are applied to the command and to the script body (`actionCommands` in
`lib/tools/toolApprovals.ts`).

**Results.** Each result keeps the exit code, an excerpt of stdout and stderr, the working folder and the script.
`Verification.projectChecks.notes` lists what was not run or not finished and why (a missing tool, a skipped
script, a project the task did not change, a limit). A
passing syntax check, build or test proves what it exercised and nothing else. Project scripts run with the user's
rights; none of this is a sandbox.

**In a coding task** the coordinator does not discover project checks when it verifies. When a worker's run has
ended and its receipt is built, `pinWorkerProjectChecks` (`lib/review/codingVerification.ts`) stores the plan for
that worker's deliverables in `coding_verification_plans`, and the coordinator's `verify_task` runs the plan of the
latest worker (`coordinatorProjectChecks`). Before the first handback there are no project checks. What the
coordinator's `verify_task` finds is saved as the outcome of the latest batch that did work
(`recordCoordinatorVerification`, table `coding_batch_verifications`); the dead-end rule counts batches by it. See
[CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md).

## The command preflight on Windows

A `command` check is a shell command. It passes when its exit code is the expected one (`exitCode`, 0 by default),
it neither timed out (120 seconds) nor was stopped, and, when `expected` is given, stdout contains that text.
`expected` is a substring of stdout, not an exit code; without it the exit code alone decides.

On Windows commands run in Windows PowerShell 5.1, where a line a model writes for another shell often does not
parse. Before `verifyTask` starts any check, `acceptanceCommandSyntax` (`lib/review/acceptanceCommandSyntax.ts`)
therefore parses every active command check with PowerShell's own parser. On other platforms it does nothing.

- The commands go to a fixed helper script as JSON on standard input (at most 256 KiB). The helper builds the
  syntax tree with `Parser::ParseInput`; no command is executed, expanded or imported.
- The helper is the system's `powershell.exe`, started without a profile, with module auto-loading off, the three
  modules shipped with Windows loaded by path, and an environment reduced to the system folder and the `PATH` of
  the app's development environment (`developmentEnvironment`). It has eight seconds.
- It reports at most 16 problems, each with the check, a code, a message, a line and a column:

| Code | Problem |
|---|---|
| a PowerShell parser error | the command does not parse, for example a quote escaped with a backslash |
| `CommandNotFound` | a plain command name that is neither a built-in command, nor on `PATH`, nor a function or alias the command declares itself. A path such as `.\verify.ps1` is accepted even when the file does not exist yet |
| `NestedPowerShellCommand` | `powershell` or `pwsh` with an inline or encoded command. The outer parse cannot validate the inner program; `powershell -File <script>` is accepted |
| `NullableSelectStringBoolean` | a literal `Get-Content ... \| Select-String ... -Quiet` with `expected` `False`. In PowerShell 5.1 that pipeline prints `True` or nothing, never `False` |

A check with a problem is not run. Its result fails with `Saved command was not run: <message>. Replace the check
with revise_checks.`, and the other checks run as usual. When the helper itself cannot run or returns something
unreadable, verification does not start and the tool call fails with that reason.

The preflight does not validate a native program's arguments, a command invoked through a variable, the contents of
a script the command runs, or whether the check proves what its description says. A coding coordinator has no
command checks at all ([CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md)). What a page shows and does is checked
with `browser` checks, not with a shell command ([HARNESS.md](HARNESS.md), section 4).

## What a failed check tells the model

The tool result is `verificationForModel` (`lib/review/verification.ts`). It contains every check with its detail
and useful evidence (for a command: exit code and the excerpts of stdout and stderr), the state of every
requirement (`acceptanceCoverage`: covered, failed or unverified, with the reason), the kinds of checks that ran and
what they do not establish (`scope`), the project-check notes, and one instruction for what comes next:

- the task owner: fix the cause and verify again, or add a check for a requirement that none can prove;
- a coding coordinator: dispatch a repair, read the changed source, verify again;
- a coding worker: return the failures to the coordinator; it may not widen its batch or change the checks.

When a contract check failed, the result also says what to do if the check itself is wrong (`ifACheckIsWrong`).
Left out of the model's view and kept in the stored verification are the file manifest (replaced by one
`evidenceVersion` hash), the repeated command text, process bookkeeping and timings. A result of 10 KiB or more is
archived like any large tool result and reaches the model as a view of at most 8 KiB
(`projectVerificationObservation`, `lib/review/verificationObservation.ts`): the verdict, the counts, the unproven
requirements and the failed checks with excerpted output. Passing checks are only counted, and the full result is
read page by page with `obs_recall`.

**After a failure.** A final answer on a failed verification is not accepted, and the same verification is not run
again while nothing changed: the comparison is the contract, the deliverables' hashes and the pinned project inputs
(`verificationInputs` in `lib/agent/runLoopCompletion.ts`). The completion decision is `blocked`, with the failed
checks and unproven requirements as the reason. `handleBlocked` then lets the run continue while that state keeps
changing, and ends it as `needs_review` when the same state has been pointed out `SAME_BLOCK_LIMIT` (2) times already,
or when no round, time or request is left ([HARNESS.md](HARNESS.md), section 8). A changed file, contract or
project input is verified again. A coding worker is not sent back: its failed result ends its run as a handback.
Continue reruns the saved checks first, under the usual approvals (`runResumeVerification`), and the model repairs
from that result.

**Outputs a call did not declare.** `run_command` and `mcp_call` take `outputs`: the files the call delivers, `[]`
for none. A call without it leaves the run's output scope unknown (`noteArtifactScope`,
`lib/review/artifactRegistry.ts`), which is not proof that no file was produced. The verification a final answer
starts then fails its `Declared output scope` check, the answer is not accepted, and the model has to call
`verify_task` with `outputs` and answer again. So that it need not answer twice, the result of such a call says so
at once, in the field `undeclaredOutputs` (`UNDECLARED_OUTPUTS_HINT`; `undeclaredOutputsNote` in
`lib/agent/runLoopDispatch.ts`): declare the outputs with `verify_task` before answering, do not repeat the call,
and give `outputs` with later calls. The reminder distinguishes this local check from an external submission.
An action alone needs no optional message in the service, even if the agent makes the call from code.
The reminder appears only where an answer would be held: the role verifies its files (the
task owner, a coding worker), the scope is open, and `verify_task` is among the bot's tools. Every such call is
told, since each one opens the scope again. While the scope stays open, the result of any other tool carries a
shorter reminder in the same field (`UNDECLARED_OUTPUTS_REMINDER`): with two real models the note was followed in 8
requests of 8 while it stood in the latest result, and the model answered at once in 1 to 3 of 8 once another
result stood after it, in none of 8 with the reminder there. A command that gave its outputs and `verify_task`
itself are not told. The check is unchanged, so a model that does not follow the hint is stopped as before. The log line `output_scope.hint` names the run and the tool, never the command, and counts how
often outputs are left out.

**A folder under a declared name.** Outputs are files. A folder that exists is refused as an output when the call
is admitted (`declaredArtifactPaths`). A folder the call itself makes, an unpacked archive or a build tree, does not
exist yet when its name is given, so the name is taken. When the call has returned and there is a folder under a
name it brought, the name is not kept (`withdrawFolderOutputs`, `lib/review/artifactRegistry.ts`; the owner's
decision of 2026-12-20): its record is removed, the task event `artifact_folder_declaration_withdrawn` keeps what
was withdrawn, the result lists it in `folderOutputs`, and the output scope is open again. From there it is the
paragraph above: the `Declared output scope` check holds the answer until the model calls `verify_task` with
`outputs`, the files it delivers (at most 32) or `[]`, and the result says so at once, with
`FOLDER_OUTPUTS_HINT` in the field `undeclaredOutputs`; the log line is `output_scope.folder`. Files named beside
the folder in the same call are recorded as usual. A call that failed after it made the folder is treated as one
that returned; it has no result to carry the note, so the reminder with a later result and the check tell the model.

A name the task already had a record of is not withdrawn, with a hash or without. It stays in the registry and is
corrected as every folder there was before this decision (`reconcileDirectoryDeclarations`): a folder of up to 32
files only by a list of every file in it, and a larger one refuses every `verify_task` with `outputs`, for any
file, so the run can only delete the tree. That holds for a record made before this decision, for a file a command
delivered that is a folder now (within one run the list of the folder's files retires it), and for a name an
earlier call gave and did not make, when a retry makes a folder under it. The last is a known limit: counting such
a name as new would let a later call retire an output the run still owes by making a folder under its name, which
is the owner's to decide.

**A check that is wrong.** The requirements are fixed once work has started; the checks are not. The task owner
replaces a wrong check with `revise_checks` and a reason. The old check stays in the contract, marked superseded,
and a replacement made after work started is listed with the result (`Checks replaced during the task: ...`), as is a
contract that was first set only after the work ([HARNESS.md](HARNESS.md), section 3). The
tool's own description tells the model never to replace a correct check to hide a defect. A coding worker has no
contract tool and reports a wrong check in its handback.

**A requirement of the wrong kind.** A requirement's text is fixed; its kind, which says how it is proven, can be
corrected once in one direction. A requirement recorded as a behavior that is about a file or its content ("the
total is computed, not written as a constant") can never be proven as one: nothing done with the page shows it, and
a check of the file proves an artifact only. The owner corrects it to artifact with `kinds` of `revise_checks`, a
reason and a check of what the file says, and the correction is listed with the result (`Requirement kinds corrected
during the task: ...`). The harness records the reason and does not judge it ([HARNESS.md](HARNESS.md), section 3).

**A checker that could not start.** `invalidCheckerReason` (`lib/review/verificationFailure.ts`) recognises two
cases in a failed command check: the preflight refused it, or the shell could not find the command itself (a plain
command line, `CommandNotFoundException`, and the same command name at the start of the diagnostic). An error
inside a script or a program the command starts is an ordinary failure, not this case. The product is not at fault
here, so repairing it would not help: the completion decision for the task owner is `stop`, the run ends as
`needs_review` with `The checks could not run: ...`, and in a coding task no further worker is dispatched. The way
out is to replace the check with `revise_checks`; saving the revised contract discards the recorded verification,
and the next `verify_task` runs the new check. That a command resolves says nothing about whether it tests the
right thing.

## Tests

`tests/project-checks.test.mjs`, `tests/acceptance-command-syntax.test.mjs` (the preflight, with the system's
PowerShell), `tests/verification.test.mjs`, `tests/verification-failure.test.mjs`,
`tests/harness-completion.test.mjs` and `tests/run-loop-completion.test.mjs`.
