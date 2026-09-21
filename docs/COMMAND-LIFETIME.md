# Workspace command lifetime on Windows

`runWorkspaceCommand` in `lib/workspace.ts` delegates Windows commands to
`lib/windowsJob.ts`. A command has a bounded lifetime: ordinary descendants are
terminated when the primary shell finishes, is cancelled, or reaches its timeout.
Starting a background server from a command does not keep that server alive after
the command returns. Unix retains its existing process-group cancellation path;
the Windows evidence below does not establish Unix descendant containment.

The Windows launcher creates an unnamed Job Object with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. It creates PowerShell suspended, assigns it
to the job, then resumes it. Assignment failure never runs the command. No
breakaway flag is enabled. Child stdin is NUL, and an explicit inherited-handle
allowlist contains only stdin/stdout/stderr, excluding both the job handle and
the separate Node-to-launcher cancellation pipe. Parent process loss closes that
pipe; unexpected launcher loss closes its non-inherited job handle.

After ordinary completion, cancellation or timeout, the launcher calls
`TerminateJobObject` and polls job accounting for `ActiveProcesses == 0` for at
most five seconds. Only this observation produces `terminationProof` with
`kind: "windows-job"` and `empty: true`. If the launcher fails to provide proof,
the result contains `terminationError`; the tool-operation owner must remain
uncertain. A PID existence check alone is not termination evidence. Node also
bounds launcher startup/cleanup and force-closes a stuck launcher, retaining the
uncertain result if its final accounting was unavailable.

The trusted C# helper is compiled once per Node process with built-in Windows
PowerShell/.NET, into a fresh private-user temporary directory. Normal process
exit attempts to remove that directory. Compilation failure is fail-closed: no
fallback launches an uncontained command. Native layouts use `IntPtr`/`UIntPtr`
and the assembly has no architecture-specific binary dependency. Windows x64 was
executed locally; Windows ARM64 compatibility remains unverified on hardware.

This is lifecycle management, **not an OS security sandbox**. Commands retain
the user's permissions. Work requested through another service/broker (for
example WMI `Win32_Process.Create` or Task Scheduler) is not necessarily a
descendant in this job. Neither this accounting nor the workspace path helpers
prove that such externally owned work has stopped. Recovery from an uncertain
operation must not be reduced to an unchecked "unlock" button.

These semantics follow Microsoft's [Job Objects documentation](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects).

## Executed evidence

`tests/windows-job.test.mjs` starts actual processes through production
`runWorkspaceCommand`: a Node parent creates a detached Node grandchild with
ignored stdio. Tests cover normal completion, cancellation, timeout, loss of the
owning Node process, UTF-8 output and nonzero exit codes. They assert empty-job
proof where the owner survives, process exit and stopped filesystem heartbeats.
No LLM, paid provider, installed profile, or user clipboard is involved.

Local Windows x64 results: 7/7 job tests, 6/6 existing workspace tests, TypeScript
check passed. The first compile plus command took about 0.72 seconds; subsequent
short command launches took about 0.5 seconds. Machine load affects these timings.
The latest actual result is retained under
`tests/.tmp/windows-job-proof/proof.json` (ignored test output).
