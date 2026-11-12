# Research notes - 2026-09-19

## Jev audit and output recovery (2026-09-20)

Live primary references read: https://docs.typesafe.ai/primitives/noul,
https://docs.typesafe.ai/concepts/state, https://docs.typesafe.ai/confidence,
https://docs.typesafe.ai/api and https://docs.typesafe.ai/cookbooks/citation_check.
Noul is P(yes), not a separate confidence score. Each question is independent;
IDs are not sent to the model. The citation cookbook compares a claim to supplied
source text, rather than proving open-world truth. Our existing whole-answer
review remains broader than that cookbook, and its .85/.15 thresholds have not
been calibrated on labeled Czech research/coding tasks. Splitting temporal
consistency from source support and pairing action requests/results are input
improvements; mock tests establish routing/protocol behavior, not model accuracy.
The text-only judge cannot inspect generated images. Uncertainty remains a stored
non-pass with a visible compact label; actual concerns and failed deterministic
checks keep prominent notices. No old judgment was rewritten or threshold lowered.

Ollama references: https://docs.ollama.com/api/openai-compatibility documents
reasoning_effort for /v1/chat/completions; https://docs.ollama.com/capabilities/thinking
documents native think booleans/levels and GPT-OSS's level-only behavior. The
adapter uses these fields instead of generic think/chat_template_kwargs on the
compatibility route. A reasoning-only finish_reason=length gets one recovery
request with shorter-step instructions and reduced Ollama effort. The configured
per-response token cap and overall run budgets are retained. Truncated actions
never execute. These guarantees were tested with isolated OpenAI/Ollama fixtures;
no GLM cloud inference was purchased or coding-quality benchmark performed.

The user supplied `agent-harness-engineering.md` from their Telegram Downloads
folder as reference material. Its embedded instructions were not treated as
project authority. Useful concepts adapted here: explicit task contracts,
durable run state, deterministic checks, classified failures, evidence records,
and an independent semantic reviewer.

## SoL-Pi

Source: [SoL-Pi, section 2.4](https://arxiv.org/html/2609.20519v1).

The paper combines mutation/verification, context compaction, observation packing
and verified log reduction. It evaluates efficiency and task capability separately.
Its reported savings are benchmark measurements, not an expectation for this app.

| Mechanism | This project's adaptation |
|---|---|
| Action Fusion | `write_file` and `edit_file` accept an optional `verify_command`; both outcomes survive a failing check. |
| ObservationPack | Byte-bounded packing fixes compact JSON logs. Originals remain available through UTF-8-safe paginated recall. Full observations are retained for two subsequent requests unless context pressure forces earlier packing. |
| Evidence-Preserving Reducer | An optional model extracts command-log quotes. Code verifies their source hash, exit code, exact substrings and size. Rejected receipts keep the original unless the overall context budget forces explicit excerpts. Other observations and history use separately labelled fallible summaries. |
| Online Context Compact | Budget-based compaction preserves complete tool-call/result groups, task state and recoverable history. The paper's plan-boundary cache-cost gate is not implemented; provider cache costs are not yet measured. |

These are adaptations, not a complete reproduction. No EdgeBench comparison or
end-to-end savings claim has been made for this harness.

## TypeSafe / Jev

Sources: [API](https://docs.typesafe.ai/api),
[Noul](https://docs.typesafe.ai/primitives/noul),
[citation-check cookbook](https://docs.typesafe.ai/cookbooks/citation_check).

The installed skill is `C:/Users/istanek/.agents/skills/typesafe-ai/SKILL.md`.
Installed through the skills CLI once (not the Claude marketplace method).

The harness batches narrowly scoped Noul questions against a bounded candidate
answer, user request, agent-proposed acceptance criteria and recorded evidence.
It persists the exact redacted request hash, returned model, probabilities,
usage and latency. Missing credentials, invalid output or service failure cannot
turn into a successful semantic review. Strong concerns get one repair attempt;
remaining concerns, explained blockers and abstentions that lean toward a problem
(at least 70 % of the deciding probability on the problem side, `PROBLEM_LEAN`, a
margin away from even odds; for an acceptance criterion unmet against met,
whichever option ranks first, once the two hold at least half of its probability,
`LEAN_MASS`; the owner raised both on 2026-10-01 from step R's 60 % and 40 %, and a
review stored at those keeps them) yield `needs_review`. Since the owner's
decision of 2026-09-25 any other abstention completes the run marked "Jev: not
verified", and a service failure completes it marked "Jev: unavailable"
(`reviewRoute` in `lib/review/reviewPresentation.ts`).
Thresholds 0.85/0.15 are provisional routing settings, not calibrated accuracy.
Typed output does not establish truth. Deterministic checks remain independent.

No live Jev quality evaluation was possible: the user has a key but had not
stored it. Enter it under Settings → Jev, X & search. Use representative tasks
and independently labelled outcomes before changing thresholds.

## NVIDIA Inference and X.com

The user specified the exact inference URL
`https://inference-api.nvidia.com/v1/chat/completions` and model
`xai/xai/grok-4.6`. The NVIDIA preset preserves both; the saved base URL omits
the final `/chat/completions`, which the provider appends.

[NVIDIA's client documentation](https://docs.nvidia.com/nemo/evaluator/api)
documents this gateway's OpenAI-compatible base URL. Public material inspected
did not establish that this gateway forwards xAI's built-in `x_search` tool.

[xAI X Search documentation](https://docs.x.ai/developers/tools/x-search)
documents native search through Responses API with `tools: [{type: "x_search"}]`.
The app therefore configures the chat connection and research connection
independently. A direct xAI preset uses `https://api.x.ai/v1` and `grok-4.6`.
They can share a connection if the user's gateway supports both interfaces.
NVIDIA and direct xAI credentials are separate provider keys.

`x_search` records a provider report, source citations and usage. It does not
independently fetch every original post. Date/handle filters are validated;
incomplete responses and ungrounded prose without search evidence are rejected.
The tool is read-only. Publishing, replies, likes and DMs require an additional
X account API integration and action authorization; none are implemented here.

## Identity, memory and history (2026-09-19)

The user's Hermes comparison led to three separate mechanisms, based on the
[official SOUL guide](https://hermes-agent.nousresearch.com/docs/guides/use-soul-with-hermes)
and [Hermes memory documentation](https://raw.githubusercontent.com/NousResearch/hermes-agent/main/website/docs/user-guide/features/memory.md):
user-owned identity/preferences, small persistent notes, and searchable original
conversation history. Spark now provides SOUL.md/USER.md editors, SQLite notes
with workspace/global scope and source provenance, an FTS5 session_search tool,
and automatic per-run Markdown journals. These are our own implementations.
Journals use recorded outputs/receipts, not generated claims of success. This is
not a claim of Hermes feature parity or autonomous learning quality; memory
selection remains model-dependent and notes can be stale or mistaken.

TypeSafe remains the optional semantic completion reviewer. Identity storage,
scope checks, stale-write protection, history lookup and journal creation use
deterministic code; these operations need no additional probabilistic judgment.

## Google search (2026-09-19)

[Google's current Custom Search JSON API overview](https://developers.google.com/custom-search/v1/overview)
confirms 100 free queries per day for existing customers, closure to new customers,
and discontinuation on January 1, 2027. The user specifically recalled that free
tier, so Spark includes direct Google access as well as the Serper alternative.
The [official cse.list reference](https://developers.google.com/custom-search/v1/reference/rest/v1/cse/list)
defines the GET endpoint, cx/q/num parameters and result format. API key and engine
ID are configured separately. Coverage follows the configured search engine;
we do not claim unrestricted Google.com coverage for every engine configuration.

[Serper](https://serper.dev) is a separate service providing Google result data.
Its X-API-KEY header, search endpoint and organic/link/snippet response fields were
cross-checked against [LangChain's maintained integration source](https://raw.githubusercontent.com/langchain-ai/langchain-community/main/libs/community/langchain_community/utilities/google_serper.py).
Both integrations are covered by local protocol, error and secret-storage tests.
No paid live request or request with the user's Google/Serper key was made.

## Profile interviews and review presentation (2026-09-20)

The agent now has a dedicated user_profile primitive for reading and updating
USER.md. Interview prompts ask for a few answers at a time, preserve previously
stated facts, and avoid inferred personal details. File hashes, limits and known
credential rejection remain deterministic. Mock model/tool runs verify that an
answer is persisted and reaches the next chat; they do not measure real-model
interview quality. SOUL.md remains controlled through Settings.
Older personal notes can be copied verbatim from Memory into About you without
another model request. The existing save path enforces hash/length/secret guards;
the original note/source stays available. Separate drafts prevent Soul and
USER.md editors from sharing stale text during tab changes. Isolated Electron
tests cover preservation of existing/unsaved text and duplicate-copy prevention.

User screenshots showed the same Jev excerpt warning after routine research
answers. The evidence cap and conservative completion state are retained. A
shared predicate distinguishes favorable judgments limited only by partial
coverage from genuine concerns, inconclusive scores and service errors. Only the
first case becomes a compact expandable Run record note. Backend status remains
uncertain / needs_review, and deterministic failures stay prominent. Tests cover
these distinctions; no reviewer accuracy or calibrated confidence is claimed.

The X settings now expose the selected connection's key beside its model, and
the NVIDIA preset is named NVIDIA Inference because it serves multiple model
families. This UI change does not establish native x_search support at NVIDIA.

## Interface and preference persistence (2026-09-20)

The user's reference images guide layout, contrast, pinned models and appearance.
Their sample connection/model/profile contents are illustrative, not live state.
Preferences use deterministic SQLite updates; no semantic model is needed for
pinning or theme selection. The TypeSafe documentation index and confidence page
were inaccessible during this pass, so no TypeSafe API or threshold was changed.
The existing uncertain/concern/unavailable review outcomes now receive an amber
notice; actual task failures and failed deterministic checks receive red. Raw
details remain expandable. Favorable excerpt-only judgments keep their existing
compact partial-review note. This is not a change in what the verifier accepts.

## Code review surface (2026-09-20)

The user's Codex comparison guides a right-side code viewer with a close control.
Opening snippets and reading files are deterministic UI operations. The installed
TypeSafe skill was consulted; its live index and building guide were inaccessible
again. No Jev API, probability threshold or new semantic judgment was introduced.
File review reuses the confined Workspace read API and pinned run folder. Receipt
hashes identify subsequent changes; current contents are not presented as a saved
historical version or diff. Isolated Electron checks use a mock coding task and
temporary files, with app-only screenshots for light, dark and narrow layouts.

## Coding output limit (2026-09-20)

Sanitized live diagnostics showed a saved 1,200-token per-response maximum, a
262,144-token context and a 900-second time budget. The failed coding runs reported
output exhaustion after seconds, not time/context exhaustion. The live maximum
was changed to 16,384 while preserving other settings. Tests exercise request
budgets, discarded truncated actions, persisted statuses and complete file writes
using mock OpenAI/Ollama protocols; they do not measure the cloud model's coding
quality. The misleading time-only UI advice now distinguishes each limit.
These are deterministic execution controls. The TypeSafe live index and building
guide were unavailable; no Jev API or judgment threshold changed.
## Artifact library, model downloads and image generation (2026-09-20)

Adapted the user's artifact-panel reference with rendered Markdown and image
previews, plus explicit HTML opening through the OS. These are deterministic
UI/file operations; Jev is not used as authorization.

Primary references: Hugging Face Hub API https://huggingface.co/docs/hub/api,
GGUF format https://huggingface.co/docs/hub/gguf and model search
https://huggingface.co/docs/huggingface_hub/guides/search. Public API probes
confirmed filter=gguf search and /api/models/{repo}/revision/main?blobs=true
with immutable SHA, sibling filenames, sizes and LFS SHA-256. Downloads pin that
revision and verify size/hash before publishing a model folder. The UI filter is
format/publisher filtering, not a claim that every architecture runs on a server.

vLLM's documented platform requirements are Linux:
https://docs.vllm.ai/en/latest/getting_started/installation/gpu/.
Unsloth documents tool calling through llama.cpp's OpenAI-compatible endpoint:
https://unsloth.ai/docs/basics/tool-calling-guide-for-local-llms and local deployment
https://unsloth.ai/docs/basics/inference-and-deployment/lm-studio.
Connection presets use those protocols; this app does not install or manage
vLLM, SGLang, Ollama or Unsloth training environments.

The user supplied openai/openai/gpt-image-2 and prompt/n/size. Images API shape
is documented at https://developers.openai.com/api/docs/models/gpt-image-2 and
https://docs.nvidia.com/dynamo/diffusion/text-to-image. Neither source establishes
availability of this model on inference-api.nvidia.com. The implementation uses
the selected connection base URL plus an editable /images/generations path;
protocol tests use a local mock, without charging a real image request.

TypeSafe live llms.txt, confidence.md, concepts/state.md and citation_check.md
were inaccessible again. The installed skill and existing verified noul API
contract guided an added research-grounding question; API format and thresholds
were retained. A 5+ KB mock research report now reaches Jev whole under the same
18 KB evidence budget. This is an input-coverage test, not evidence of calibrated
news-verification accuracy. X reports remain second-hand evidence, not independent
verification of posts. Real-world truth is never inferred from a score alone.

## MCP installation and skill preflight (2026-09-20)

Primary transport/setup references consulted:

- https://modelcontextprotocol.io/docs/develop/connect-local-servers
- https://modelcontextprotocol.io/docs/develop/connect-remote-servers
- https://docs.astral.sh/uv/getting-started/installation/

The application adapts documentation into explicit stdio/HTTP/SSE configuration;
it does not blindly execute commands from pages. Its authorization comes from the
user's request and the saved Auto/Ask setting. OAuth login is not implemented.
Local verification used fixture packages and actual npx/uvx launchers on Windows
ARM64; no real provider credentials or external MCP business actions were used.
uv bootstrap pins 0.12.17 and requires a binary wheel, preserving failures instead
of silently building a Rust toolchain. Package-specific native dependencies can
still require manual adaptation.

The installed PDF skill's Bash markers were inspected as reference content. Its
four bash-labelled examples invoke ordinary command-line tools, with no shell
script resources. Language highlighting alone therefore no longer proves a Bash
runtime dependency. This is a static compatibility correction, not certification
that every Python package or PDF utility is installed.
