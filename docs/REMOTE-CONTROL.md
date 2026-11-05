# Relay remote task bridge

An opt-in MCP bridge lets an external assistant submit a task to a running Relay
host, choose an owner-approved model profile, inspect its result, and stop it.
The host can run Windows, macOS or Linux. The client can run on another computer;
Grok Bot's command-based custom MCP support is the intended first integration.
This feature does not change the application version or require a new provider.

## Host setup

1. Build/run a checkout containing the feature and open **Settings > Remote control**.
2. Create an access token. It is shown once; store it in the connector's private
   credential file. Relay stores only its SHA-256 hash. Do not paste it into chat.
3. Add a model profile: choose an existing connection and an exact model ID.
   For a hybrid team, expand **Models for individual agents** and override the
   connection/model for selected bots. Other bots use the profile's default.
4. Add an existing project folder, task-owner bot and the profiles that project
   permits. These settings are saved separately from normal connection defaults.
5. Choose an unused local port (8788 by default), enable remote control, and save.
   The UI must report **Listening**; a configured address alone is not a connection.
6. For a client on another machine, configure your own HTTPS reverse proxy/tunnel
   to `http://127.0.0.1:8788/mcp`. Enter its exact public HTTPS `/mcp` URL in Settings
   if the proxy preserves the public Host header. Forward the Authorization header.
   No tunnel, DNS entry, external service or firewall rule is created automatically.

Keep Relay and its model server running and prevent sleep during local work.
Grok Bot runs in the cloud; keeping its Windows app open is not what keeps Relay
jobs alive. The host executes those jobs and retains its own data and workspace.

## MCP client / Grok Bot adapter

The bridge is Streamable HTTP with a dedicated bearer credential. It is separate
from Relay's authenticated desktop HTTP server; never forward the desktop port
or use its session token for this connection. There is no OAuth server in this
first implementation. For Grok Bot use a command-based MCP adapter, which keeps
the bearer credential in a private file on its computer.

On the MCP client's computer, obtain the feature checkout and install its locked
dependencies with `npm ci`. Create a private token file outside the checkout.
On Unix use mode `0600`; on Windows protect its ACL for the account running the
connector. Populate it through your secure credential-transfer mechanism.

Use this **template**, replacing paths and the example hostname:

```json
{
  "mcpServers": {
    "relay": {
      "command": "node",
      "args": ["/absolute/path/to/relay-ai/scripts/grok-relay-mcp.mjs"],
      "env": {
        "RELAY_BRIDGE_URL": "https://relay.example.com/mcp",
        "RELAY_BRIDGE_TOKEN_FILE": "/private/path/relay-token.txt"
      }
    }
  }
}
```

The command runs on the MCP client's computer, which for Grok Bot is its cloud
computer. A path on your Windows host is not automatically available there.
Loopback HTTP is accepted by the adapter for local testing; remote connections
require HTTPS. Do not put the token value in the MCP JSON, shell arguments,
repository, prompt or run report.

The adapter and host are tested with actual SDK clients and an isolated Electron
app. A real Grok Bot account, mobile session and public tunnel remain to be tested.
Grok Bot officially supports custom MCP servers by URL or by command:
[computer and apps](https://docs.x.ai/grok-bot/computer-and-apps).

## Tools and task lifecycle

| Tool | Purpose |
| --- | --- |
| `relay_catalog` | Approved project/profile IDs and model choices; not a readiness probe |
| `relay_submit_task` | Submit `requestId`, `projectId`, `profileId`, `prompt`; return immediately |
| `relay_task_status` | Current attempt, model, terminal state and pending approval count |
| `relay_task_result` | Terminal answer/error; no arbitrary file-reading endpoint |
| `relay_stop_task` | Cancel the current attempt and its owned work through normal Stop |

Choose the profile explicitly for each task. Poll every 5–10 seconds while it is
running. There is one active remote task at a time and a 120-request/minute bridge
limit. Normal interactive chats retain their existing concurrency/admission rules.

Reuse the same request ID for retries of the exact same submission. Different
content with an existing ID is rejected. A client disconnect does not cancel the
run. No task is replayed automatically after restart. Deleting a chat retains a
minimal request-ID/digest tombstone (no prompt or answer), preventing delayed
requests from recreating deleted work. Removing an approved project revokes remote
access to its earlier results.

Run status is authoritative: `needs_review`, `failed`, `stopped` and `interrupted`
are not success. A terminal answer is not independent proof its claims are correct.
Existing completion verification and review still apply. Open the chat in Relay
to inspect full evidence and file outputs. Stop does not automatically Continue.
Continue is currently performed in Relay; its persisted model policy remains in
force, including after restart. The connector cannot approve tools; pending
approvals must be reviewed in Relay on the host.

## Model selection and boundaries

- Model profiles apply per task and to its delegated agents. Ordinary bot models,
  saved connections and unrelated chats are not rewritten.
- A local-only profile accepts loopback/private-IP model connections and rejects
  known cloud-model suffixes. All permitted provider requests are checked against
  the task's pinned endpoint ID, model and origin before dispatch; redirects fail.
  A later connection edit cannot silently move that task to a new provider origin.
- This is a routing policy, not attestation of the backend: an owner-configured
  local proxy could itself forward requests elsewhere. Tool services such as web
  search and image generation retain their separate configured behavior. Local
  model selection does not make Grok Bot or every tool local.
- Load the selected model on its server first. Managed loading is reported as a
  retryable preflight refusal. This version does not load/unload arbitrary models,
  schedule GPU memory or automatically escalate to a paid provider.
- Jev helpers are disabled for remote profiles; context reduction uses the
  profile's default model. Unapproved auxiliary provider requests are rejected.
- Project folders and task-owner bots are an explicit grant to use those bots'
  existing tools/accounts/permissions. This is not an OS sandbox for shell code.
- The single access token grants the configured remote projects. Rotation blocks
  new requests using the old token. Disabling the listener stops remote access;
  it does not silently terminate already accepted work. Use Stop in Relay for it.

Possible follow-ups: OAuth onboarding, per-client credentials, narrowly scoped
remote approvals/Continue, downloadable artifacts, model-readiness discovery and
budgeted cloud escalation. These are not implemented by the initial bridge.

## Verification

```sh
npm run typecheck
npm run lint
npm test
SPARK_BUILD_DIR=.next-grok npm run build
npm run test:ui -- --build-dir=.next-grok remote-control
```

Tests use disposable SQLite databases/workspaces, local fixture inference, real
MCP transports and the actual Electron UI. Mac UI tests use the test keychain.
They do not use personal profiles, provider keys, live inference or a Grok account.
