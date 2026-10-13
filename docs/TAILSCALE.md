# Remote models over Tailscale

In **Settings → Connections → Tailscale**, choose a remote device and its model
server, check the URL, select **Test remote server**, then **Save settings**.
The filled form is included in this save; **Add connection** is optional when you
want to prepare several servers before saving. Select a served model in the
normal model picker (updated without restarting the app) or assign it
to a bot. Tailscale is the network transport; Ollama and OpenAI-compatible servers
keep their existing model/tool APIs.

## Before connecting

1. Install the [official Tailscale client](https://tailscale.com/download) on the
   harness computer and the model server. The [stable package list](https://pkgs.tailscale.com/stable/)
   includes native Windows ARM64 installers. Sign in through Tailscale on both
   devices and ensure your tailnet permits their connection.
2. Start the model service on the remote computer. It must listen on an address
   reachable over Tailscale, or expose a localhost service through private
   [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve).
3. Allow the chosen service port in the host firewall and your tailnet access
   rules. Use the service's API key if configured; do not paste Tailscale account
   or authentication keys into the harness.

Suggested direct URLs (replace the example host and match the server's actual port):

| Server | Base URL | API type |
| --- | --- | --- |
| Ollama | `http://spark.your-tailnet.ts.net:11434/v1` | Ollama |
| llama.cpp | `http://spark.your-tailnet.ts.net:8080/v1` | OpenAI-compatible |
| vLLM | `http://spark.your-tailnet.ts.net:8000/v1` | OpenAI-compatible |
| LM Studio | `http://spark.your-tailnet.ts.net:1234/v1` | OpenAI-compatible |

A private HTTPS proxy may instead use `https://spark.your-tailnet.ts.net/v1`, or
its own API path. You can enter a Tailscale IP directly, including bracketed IPv6.
[MagicDNS](https://tailscale.com/docs/features/magicdns) supplies device names when
enabled; if names do not resolve, try the device's Tailscale IP.

## What the app does

Opening this panel or selecting Refresh devices runs the installed local CLI's
fixed, read-only `tailscale status --json` command, with a timeout and output limit.
Only bounded device names, DNS names, IP addresses and online state reach the UI;
account data, authentication URLs and raw CLI output are omitted. The command runs
without a shell or visible console. Local installation lookup supports Windows
ARM64 and x64, as well as standard macOS/Linux CLI locations.

Device selection suggests a URL; it does not scan devices for services. A Tailscale
online status describes the device's control-plane connection, not model-service
availability. **Test remote server** explicitly requests the model list through
the existing server-side provider adapter. It does not generate text or use Jev.
The pending form survives switching Settings sections. **Save settings** validates
and saves it together with other connection edits; invalid entries remain open
for correction. **Add connection** moves it into the unsaved connection list and
clears the helper, so saving does not add it twice. Saved servers appear as ordinary
connections below the helper. Stored keys use the same secret store and
origin-change protections as other connections.

The app does not install Tailscale, sign into a tailnet, change firewall or access
rules, start remote runtimes, or expose the harness to other computers. Those remain
under the user's existing Tailscale and server setup. All configured URLs also
continue working without this helper if the operating system can reach them.

## Troubleshooting

- **Not installed:** install Tailscale, then Refresh devices. If the app was open
  during installation and the CLI is still missing, restart the app.
- **Sign-in required / stopped:** connect in the Tailscale app, then refresh.
- **No visible devices:** verify the remote device joined the network and is
  visible under your access rules. A known URL may still be entered manually.
- **Device online but test fails:** check the service's bind address, actual port,
  firewall/access rules and API key. A service bound only to `127.0.0.1` cannot be
  reached directly through its device's Tailscale IP.
- **Reachable but no models:** load a model on the remote service. If it cannot
  enumerate models, set a Model ID in the connection's Advanced options.

The implementation follows the [official CLI status documentation](https://tailscale.com/docs/reference/tailscale-cli).
Automated validation uses mocked status snapshots and local fake model servers;
it does not certify connectivity to a particular user's tailnet.
