// Opt-in real package-manager check; all packages and configuration are isolated.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace } from "../tests/helpers.mjs";
import { registerMcpFromAgent } from "../lib/integrations/mcpSetup.ts";
import { disconnectMcp, callMcpTool } from "../lib/integrations/mcpServers.ts";
import { closeDb } from "../lib/storage/db.ts";

const temp = tempWorkspace();
Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_CHAT_DB: ":memory:", SPARK_MCP_SERVERS: "" });
const npm = join(temp.path, "node-fixture"), python = join(temp.path, "python-fixture"); mkdirSync(npm); mkdirSync(python);
writeFileSync(join(npm, "package.json"), JSON.stringify({ name: "spark-mcp-fixture", version: "1.0.0", type: "module", bin: { "spark-mcp-fixture": "server.mjs" } }));
writeFileSync(join(npm, "server.mjs"), "#!/usr/bin/env node\n" + readFileSync(resolve("tests/fixtures/mcp-server.mjs"), "utf8"));
writeFileSync(join(python, "pyproject.toml"), '[build-system]\nrequires = ["setuptools>=68"]\nbuild-backend = "setuptools.build_meta"\n[project]\nname = "spark-mcp-fixture"\nversion = "1.0.0"\n[project.scripts]\nspark-mcp-fixture = "fixture:main"\n[tool.setuptools]\npy-modules = ["fixture"]\n');
writeFileSync(join(python, "fixture.py"), `import json, sys
def main():
    for line in sys.stdin:
        msg = json.loads(line)
        if 'id' not in msg: continue
        method = msg.get('method')
        if method == 'initialize': result = {'protocolVersion': msg['params']['protocolVersion'], 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'python-fixture', 'version': '1'}}
        elif method == 'tools/list': result = {'tools': [{'name': 'echo', 'inputSchema': {'type': 'object', 'properties': {'text': {'type': 'string'}}}}]}
        elif method == 'tools/call': result = {'content': [{'type': 'text', 'text': msg['params']['arguments']['text']}]}
        else: result = {}
        print(json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': result}), flush=True)
`);
try {
  for (const [id, command, args] of [["npm", "npx", ["--package", npm, "spark-mcp-fixture"]], ["python", "uvx", ["--from", python, "spark-mcp-fixture"]]]) {
    const result = await registerMcpFromAgent({ id, name: id + " fixture", transport: "stdio", command, args }, temp.path);
    assert.equal(result.connected, true, result.error); assert.equal(result.tools[0].name, "echo");
    const called = await callMcpTool(id, "echo", JSON.stringify({ text: "Installed and connected" })); assert.equal(called.output.content[0].text, "Installed and connected");
    console.log(`PASS: ${command} installed a local fixture package, completed MCP handshake and called echo on ${process.platform}/${process.arch}`);
    await disconnectMcp(id);
  }
} finally { await disconnectMcp(); await globalThis.__sparkChatStopDevelopment?.(); closeDb(); temp.cleanup(); }
