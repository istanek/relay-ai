"""Relay AI as a Harbor agent, for Terminal-Bench and any other Harbor dataset.

Each task container gets the bundle that scripts/terminal-bench/build-agent-bundle.mjs builds (Relay's runtime with
its Linux dependencies, and Node for Linux) and runs scripts/terminal-bench/relay-agent.mjs: the app's own agent loop
without a window, with the task's instruction as the user's message and the container's working folder as the
workspace. The model is any server the container can reach, by default the OpenAI-compatible one on this computer.

    PYTHONPATH=scripts/terminal-bench harbor run -d terminal-bench@2.0 \\
        --agent-import-path relay_terminal_bench:RelayAgent -m <model id the server lists> \\
        --ak url=http://host.docker.internal:8080/v1

See docs/TERMINAL-BENCH.md for the options and what a run measures.
"""

import json
import os
import shlex
from pathlib import Path
from typing import override

from pydantic import Field

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPOSITORY = Path(__file__).resolve().parents[2]
INSTALL_DIR = "/opt/relay-agent"
NODE = f"{INSTALL_DIR}/node/bin/node"
REASONING = ("off", "auto", "low", "medium", "high", "max")


class RelayOptions(InstalledAgentOptions):
    url: str = Field(
        default="http://host.docker.internal:8080/v1",
        description="Base URL of the model server as the container reaches it.",
    )
    api_type: str = Field(
        default="openai", description="Connection type: openai, anthropic or ollama."
    )
    tools: str = Field(
        default="app",
        description=(
            "app: the default Spark bot as the app ships it (teammates, every tool "
            "that works without a window). core: eight file, command and check tools."
        ),
    )
    reasoning: str = Field(
        default="off", description="The connection's Reasoning: " + ", ".join(REASONING)
    )
    context_tokens: int = Field(
        default=32768, description="The model's context window, as Relay plans with it."
    )
    max_tokens: int | None = Field(
        default=None, description="Response limit; Relay's default when unset."
    )
    max_rounds: int = Field(default=100, description="Model requests in one run (1-100; 0: no limit).")
    max_requests: int = Field(
        default=300, description="Model requests of the whole task, teammates included (0: no limit)."
    )
    seconds: int = Field(
        default=3600, description="Relay's own time limit for the run (10-7200; 0: no limit)."
    )
    workspace: str | None = Field(
        default=None, description="Workspace folder; the container's working folder when unset."
    )
    bundle_dir: str | None = Field(
        default=None, description="Folder with the built bundle; .release/terminal-bench when unset."
    )


class RelayAgent(BaseInstalledAgent):
    """Relay AI's agent loop, run headless in the task container."""

    options_model = RelayOptions

    @staticmethod
    @override
    def name() -> str:
        return "relay"

    def _bundle(self) -> Path:
        folder = Path(self.options.bundle_dir) if self.options.bundle_dir else REPOSITORY / ".release" / "terminal-bench"
        if not (folder / "bundle.json").is_file():
            raise RuntimeError(
                f"No Relay bundle in {folder}: run node scripts/terminal-bench/build-agent-bundle.mjs"
            )
        return folder

    @override
    def version(self) -> str | None:
        try:
            built = json.loads((self._bundle() / "bundle.json").read_text(encoding="utf-8"))
        except (OSError, RuntimeError, ValueError):
            return None
        return built["revision"][:12] + ("-dirty" if built.get("dirty") else "")

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        folder = self._bundle()
        built = json.loads((folder / "bundle.json").read_text(encoding="utf-8"))
        await self.ensure_system_dependencies(environment, ("tar",))
        node_archive = built["node_runtime"]["file"]
        await environment.upload_file(folder / node_archive, f"/tmp/{node_archive}")
        await environment.upload_file(folder / "relay-agent.tar.gz", "/tmp/relay-agent.tar.gz")
        await self.exec_as_root(
            environment,
            command=(
                f"set -e; rm -rf {INSTALL_DIR}; mkdir -p {INSTALL_DIR}/node; "
                f"tar -xzf /tmp/{node_archive} -C {INSTALL_DIR}/node --strip-components=1; "
                f"tar -xzf /tmp/relay-agent.tar.gz -C {INSTALL_DIR}; "
                f"rm -f /tmp/{node_archive} /tmp/relay-agent.tar.gz; chmod -R a+rX {INSTALL_DIR}; "
                # node:sqlite holds Relay's database; a container without glibc fails here, before any run.
                f"{NODE} -e \"require('node:sqlite'); console.log(process.version)\""
            ),
        )

    def _run_environment(self) -> dict[str, str]:
        options = self.options
        if options.reasoning not in REASONING:
            raise ValueError("reasoning must be one of " + ", ".join(REASONING))
        if not self.model_name:
            raise ValueError("Pass the model with -m, as the server lists it.")
        env = {
            "LLM_BENCH_URL": options.url,
            "LLM_BENCH_TYPE": options.api_type,
            "LLM_MODEL": self.model_name,
            "LLM_ENABLE_THINKING": "false" if options.reasoning == "off" else "true",
            "LLM_CONTEXT_TOKENS": str(options.context_tokens),
            "LLM_MAX_ROUNDS": str(options.max_rounds),
            "SPARK_TASK_MAX_ROUNDS": str(options.max_requests),
            "AGENT_MAX_RUN_SECONDS": str(options.seconds),
            "RELAY_TB_TOOLS": "core" if options.tools == "core" else "app",
        }
        if options.reasoning not in ("off", "auto"):
            env["LLM_BENCH_REASONING"] = options.reasoning
        if options.max_tokens:
            env["LLM_MAX_TOKENS"] = str(options.max_tokens)
        # A key is read from this process's environment, never from a command line or an option.
        if os.environ.get("RELAY_TB_KEY"):
            env["LLM_BENCH_KEY"] = os.environ["RELAY_TB_KEY"]
        return env

    @override
    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        instruction_file = "/tmp/relay-instruction.txt"
        await self._upload_config_text(
            environment, content=instruction, remote_path=instruction_file, filename="instruction.txt"
        )
        out = str(self.environment_logs_dir)
        workspace = shlex.quote(self.options.workspace) if self.options.workspace else '"$PWD"'
        command = (
            f"{NODE} --experimental-strip-types --no-warnings --import file://{INSTALL_DIR}/tests/register.mjs "
            f"{INSTALL_DIR}/scripts/terminal-bench/relay-agent.mjs --instruction-file {instruction_file} "
            f"--workspace {workspace} --out {shlex.quote(out)} 2>&1 | tee {shlex.quote(out)}/relay-console.txt"
        )
        await self.exec_as_agent(environment, command=command, env=self._run_environment())

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        path = self.logs_dir / "relay-result.json"
        if not path.is_file():
            return
        result = json.loads(path.read_text(encoding="utf-8"))
        usage = result.get("usage") or {}
        context.n_input_tokens = usage.get("promptTokens")
        context.n_output_tokens = usage.get("completionTokens")
        context.metadata = {
            "relay_status": result.get("status"),
            "relay_error": (result.get("error") or "")[:2000],
            "relay_checks_run": (result.get("checks") or {}).get("ran"),
            "relay_wall_ms": result.get("wallMs"),
            "relay_requests": usage.get("requests"),
            "relay_tools": result.get("tools"),
            "relay_approvals_refused": len(result.get("approvalsRefused") or []),
            "relay_approvals_unanswered": len(result.get("approvalsUnanswered") or []),
        }
