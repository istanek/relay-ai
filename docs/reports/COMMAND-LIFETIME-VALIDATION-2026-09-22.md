# Workspace command lifetime on Windows: local results of 22 September 2026

Moved unchanged from `docs/COMMAND-LIFETIME.md` on 12 November 2026; the living description is
[COMMAND-LIFETIME.md](../COMMAND-LIFETIME.md). The text names no date: 22 September 2026 is the day it was
committed. It records one local run of the tests and what had and had not been executed on hardware by then.

## Local results

Local Windows x64 results: 7/7 job tests, 6/6 existing workspace tests, TypeScript
check passed. The first compile plus command took about 0.72 seconds; subsequent
short command launches took about 0.5 seconds. Machine load affects these timings.
The latest actual result is retained under
`tests/.tmp/windows-job-proof/proof.json` (ignored test output).

## Scope statements removed from the description

From the paragraph on the compiled helper:

> Windows x64 was executed locally; Windows ARM64 compatibility remains unverified on hardware.

From the opening paragraph:

> Unix retains its existing process-group cancellation path; the Windows evidence below does not establish Unix
> descendant containment.
