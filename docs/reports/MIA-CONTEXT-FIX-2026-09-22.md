# Mia: keep the supplied image and fit mandatory context

The reported run opened the correct image from Picaso's handoff, listed the
workspace, then independently opened four other renders in one tool-call group.
The handoff already named the intended image. Those additional reads were not
requested and consumed context without advancing the website task.

The next request failed in local context preparation, before provider dispatch.
Historical memory always reserved 1,700 tokens, even when the latest user message
and complete image tool group would fit by themselves. The selector threw before
the existing memory fitter could shrink that optional history summary.

## Changes

- Successful handoffs identify explicitly named image references separately from
  other recorded artifacts. Exact references are retained before the bounded
  artifact list is truncated; explicitly requested comparisons remain supported.
- Each model request receives a small reference instruction reconstructed from
  the latest completed handoff in the current attempt or explicit Continue chain.
  It survives history compaction, supports legacy handoff packets, and does not
  carry into a new task, another workspace or delegated child. The instruction
  tells the model to use the supplied reference and proceed to implementation,
  rather than inspecting unrelated renders discovered by a workspace listing.
- Optional history memory yields to indispensable input and up to 1,024 tokens
  of useful response space, respecting smaller configured response ceilings.
  Latest user input, tool-call/result pairs and image pixels stay intact.
  Truly oversized mandatory input still fails accurately.
- Existing conversation records are not rewritten. In the already failed run,
  the four extra images remain historical tool evidence; reference focus directs
  continued work back to the actual supplied picture.

## Verification

All 511 regression tests passed on Windows x64. The initial sandboxed run could
not create some Windows temporary files; the complete authorized rerun passed.

`tests/handoff-reference.test.mjs` covers exact selection among five renders,
multiple explicit references, path validation, old artifact retention, legacy
packets, long request excerpts, repeated Continue, new-task isolation, rejected
handoffs, workspace/child boundaries, and real prepared-context compaction.

`tests/context-memory-reserve.test.mjs` covers complete four-image tool groups at
context boundaries and provider pressure levels, response headroom, smaller
configured output limits, real overflow, and preservation of stored history.

A read-only copy of the reported conversation reproduces the original failure.
With recovery and the specific source reference included, preparation succeeds
inside its 32,768-token estimate with 1,019 output tokens available. The runtime
instruction selects exactly Picaso's supplied image. Replay data stays under
ignored `tests/.tmp/mia-context-replay/` and is not shipped.

A bounded local-provider diagnostic before the final reference change confirmed
that the reconstructed four-image request was accepted (9,915 reported input
tokens). It returned tool markup as text instead of the requested descriptions;
no tool ran. This proves transport acceptance only, not website completion or a
successful visual analysis. No cloud inference or user application/model restart
was used for these checks.

Production build: `.next-contextfix`, build ID `jlA-N5-zcqz5S4A9DDY7q`.
The actual `Start-Local-Fix.cmd` launch passed with an isolated profile: native
window visible, a second launch restored the same hidden window, and only the
test-owned window was closed. Proof:
`tests/.tmp/local-launcher-1790065233241/proof.json`.

Close the running Spark application, launch this worktree's
`Start-Local-Fix.cmd`, and use **Continue task** in Mia's existing conversation.
The launcher now selects the new build; an already running application keeps
its previous build until restarted. This validation describes the local fix;
the subsequent combined 1.0.4 publication is tracked in [release notes](../releases/RELEASE-1.0.4.md).
