# Spectre and long-running task: observed results

These are observations from an isolated Windows x64 production Electron build and the local Qwen3.8 27B Q4 model, not a general reliability guarantee. The disposable workspace and profile contained synthetic data. The run used a 32,768-token model context, a 1,000-request test allowance and a two-hour test deadline; these test limits are separate from the user's saved settings.

## Long run

A task asked the agent to inspect 6,000 synthetic service records individually, apply stated thresholds and produce and verify a CSV, without substituting a script for the analysis. The uninterrupted attempt ran for 76 minutes 23 seconds and read all 6,000 records. The independent Spectre observer remained available across 305 samples, with no sampling errors. GPU memory ranged from approximately 24,802 to 24,829 MiB. These figures characterize this workload and machine, not other models or configurations.

The attempt did **not** complete: two oversized generated tool calls exceeded the model's per-response output budget. Neither incomplete call was executed; the run ended `budget_exhausted` with no CSV. This is not a passing end-to-end task.

An explicit continuation of a disposable copy of that run produced a CSV, but it violated the original no-generated-analysis-script requirement. Independent verification found all 6,000 rows invalid. The run stopped `needs_review` after repeated ineffective inspections. The resulting file is not an accepted output.

These failures motivated smaller bounded output-recovery actions and explicit preservation of the original request in a continuation packet. Those changes improve context and recovery opportunities; they do not guarantee that a model follows the original request or produces a correct answer. Incomplete tool calls remain unexecuted. Long requests and document attachments require exact history recall; recalled image references are not image inspection.

A further continuation with the original request preserved stopped after 47 seconds: the model attempted more than 32 tool calls in a single response. No calls in that oversized response executed. The harness now discards the entire response and makes one bounded request for a smaller batch; repeated oversized responses still stop without executing partial actions. Automated regression checks cover the action boundary, but do not by themselves demonstrate that the model can finish this task.

The next real continuation produced 31 correct CSV rows, then stopped `needs_review` after repeated batches could not fit their source results in the remaining context; 5,969 rows remained missing. A further bounded pre-dispatch recovery now asks for a single read when the planned batch cannot fit useful results. It does not perform any action from the discarded response. If the model still cannot progress, the task remains unfinished. Also, this captured task has no original acceptance contract: after an action was admitted, the existing freeze prevents inventing a replacement contract. This limitation is not resolved by the batch recovery.

A subsequent real continuation exercised both the oversized-tool and source-batch recovery paths, then ran for 25 minutes 6 seconds. It produced 52 independently validated rows, with 5,948 missing. The model accurately reported that the task was unfinished, but the application incorrectly recorded `completed`: the original task's recorded plan still had three incomplete steps and the general-purpose bot had no artifact contract. Completion now checks the latest recorded plan belonging to the same durable task, offers one opportunity to continue when later steps are still pending, and preserves `needs_review` if they remain pending. A sole in-progress final step may be completed by the answer itself. This is a negative-evidence safeguard, not proof that marking a plan complete establishes correctness. Tasks without a recorded plan still require their own evidence and verification; the missing-contract limitation remains.

## Recovery boundary

A separate real Electron test killed the desktop process during model work, then reopened the profile. The interrupted run was recorded as interrupted and was not automatically replayed. The same test confirmed that a user's accepted Stop remains stopped after a hard crash. Automatic backend task restart and full isolation of the backend from the desktop process are not implemented; see [SPECTRE-RECOVERY-BOUNDARY.md](./SPECTRE-RECOVERY-BOUNDARY.md).

Native Windows ARM64 and macOS automated suites exercise platform-specific code, but the 76-minute desktop/model run above was performed only on Windows x64. Automated tests and subprocess fault injection do not substitute for an equivalent long live-model run on those platforms.
