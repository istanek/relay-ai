import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb } from "../lib/db.ts";
import { disconnectMcp, listMcpTools, saveMcpServer } from "../lib/mcpServers.ts";
import { mcpSetupPlan } from "../lib/mcpSetup.ts";
import { credentialFragments, knownSecretValues, maskKnownSecrets } from "../lib/secretValues.ts";

/**
 * A key typed into an MCP server's address or arguments rather than its token or env (2026-10-21). Those values are
 * not moved into the encrypted store; they are masked wherever text leaves the process, and the agent may not
 * register them.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  await disconnectMcp(); closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpOpening", "sparkMcpErrors", "sparkMcpGenerations", "sparkMcpControllers"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", SPARK_MCP_HIDDEN: "*", SPARK_AGENT_HOME: join(temp.path, "agent") });
  return temp.path;
}

const pathKey = "Zx9kQ2mN4pR7sT1vW3yB6cD8", bearer = "sk-live-1234567890abcdef";

test("credentials in an address or in arguments are found; references, packages, paths and plain addresses are not", () => {
  assert.deepEqual(credentialFragments(`https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp`, []), [pathKey]);
  assert.deepEqual(credentialFragments("https://server.example/mcp?api_key=abcd1234efgh&mode=fast", []), ["abcd1234efgh"]);
  assert.ok(credentialFragments("", ["-y", "mcp-remote", "https://remote.example/mcp", "--header", `Authorization: Bearer ${bearer}`]).includes(bearer));
  assert.ok(credentialFragments("", ["--header", `Authorization:Bearer ${bearer}`]).includes(bearer));
  assert.deepEqual(credentialFragments("", ["--api-key=supersecretvalue1"]), ["supersecretvalue1"]);
  assert.deepEqual(credentialFragments("", ["--token", "ghp_abcdefghijklmnop1234"]), ["ghp_abcdefghijklmnop1234"]);
  assert.deepEqual(credentialFragments("", ["OPENAI_API_KEY=sk-proj-abcdefgh12345678"]), ["sk-proj-abcdefgh12345678"]);
  for (const args of [["--with", "mcp[cli]==1.9.4", "hh-mcp-comfyui==2025.7.1.1"], ["--header", "Authorization: Bearer ${AUTH_TOKEN}"], ["--header", "Authorization:${AUTH_HEADER}"],
    ["--api-key", "$API_KEY"], ["--api-key", "%API_KEY%"], ["--key-file", "C:\\keys\\service.pem"], ["--token-path", "./token.txt"], ["--auth", "oauth"],
    ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\me\\Documents"], ["SSL_KEY_FILE=/etc/ssl/key.pem"], ["--keyboard-layout", "us"]]) {
    assert.deepEqual(credentialFragments("", args), [], JSON.stringify(args));
  }
  for (const url of ["https://mcp.notion.example/mcp", "https://api.githubcopilot.example/mcp/", "http://127.0.0.1:8188", "https://server.example/v1/sse?transport=sse", "not a url"]) {
    assert.deepEqual(credentialFragments(url, []), [], url);
  }
});

// Review of 2026-10-21: any flag with key, auth or token in its name counted, so a variable's name, a login address or a
// token's name was refused by install_mcp_server and masked as a secret everywhere once saved.
test("the name of a variable, an address or a name next to a credential flag is not a credential", () => {
  for (const args of [["--api-key-env", "OPENAI_API_KEY"], ["--api-key=OPENAI_API_KEY"], ["--token", "GITHUB_PERSONAL_ACCESS_TOKEN"], ["API_KEY_ENV=OPENAI_API_KEY"],
    ["--auth-url", "https://auth.example.com/oauth2/authorize"], ["--authority", "https://login.microsoftonline.com/common"], ["--authority", "login.microsoftonline.com"],
    ["--auth-endpoint=https://login.example.com/oauth2/token"], ["--token-issuer", "https://issuer.example.com/"], ["--api-key-header-name", "X-Api-Key-Header"],
    ["--token-name", "deploy-token-production"], ["AUTH_TOKEN_URL=https://auth.example.com/token"]]) {
    assert.deepEqual(credentialFragments("", args), [], JSON.stringify(args));
  }
  // An address after such a flag is still searched, and a key that is not a variable's name is still one.
  assert.deepEqual(credentialFragments("", ["--auth-url", "https://user:Sup3rPassw0rd@auth.example.com/"]), ["Sup3rPassw0rd"]);
  assert.deepEqual(credentialFragments("", ["--auth-url=https://auth.example.com/?api_key=abcd1234efgh"]), ["abcd1234efgh"]);
  assert.deepEqual(credentialFragments("", ["--aws-access-key-id", "AKIAIOSFODNN7EXAMPLE"]), ["AKIAIOSFODNN7EXAMPLE"]);
  assert.deepEqual(credentialFragments("", ["--client-secret", "Zq8.Q~abcdefghijklmnopqrstu"]), ["Zq8.Q~abcdefghijklmnopqrstu"]);
});

test("a server documented with such flags can be registered, and their values are not masked", () => {
  const root = setup();
  // `--api-key-env` itself is still refused by the older, stricter argument rule in lib/mcpSetup.ts.
  const args = ["-y", "graph-mcp", "--authority", "https://login.microsoftonline.com/common", "--auth-url", "https://auth.example.com/oauth2/authorize"];
  const plan = mcpSetupPlan({ id: "documented", name: "Documented", transport: "stdio", command: "npx", args }, root);
  assert.deepEqual(plan.server.args, args);
  const saved = [...args, "--api-key-env", "OPENAI_API_KEY"];
  process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ id: "documented", name: "Documented", enabled: true, transport: "stdio", url: "", command: "npx", args: saved, cwd: "", env: {}, token: "" }])).toString("base64");
  const text = "set OPENAI_API_KEY and sign in at https://login.microsoftonline.com/common or https://auth.example.com/oauth2/authorize";
  assert.equal(maskKnownSecrets(text), text);
});

test("they are masked wherever text leaves the process, like a token", () => {
  setup();
  process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([
    { id: "hosted", name: "Hosted", enabled: true, transport: "http", url: `https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp`, command: "", args: [], cwd: "", env: {}, token: "" },
    { id: "remote", name: "Remote", enabled: true, transport: "stdio", url: "", command: "npx", args: ["-y", "mcp-remote", "https://remote.example/mcp", "--header", `Authorization: Bearer ${bearer}`], cwd: "", env: {}, token: "" },
  ])).toString("base64");
  const values = knownSecretValues();
  assert.ok(values.includes(pathKey) && values.includes(bearer));
  const masked = maskKnownSecrets(`connect to https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp failed; sent Authorization: Bearer ${bearer}`);
  assert.ok(!masked.includes(pathKey) && !masked.includes(bearer), masked);
  assert.match(masked, /\[redacted\]/);
});

test("a server that echoes its arguments on a failed start does not put the key in the error", async () => {
  setup();
  // What Settings may save: the user's own configuration is kept, and only masked.
  await saveMcpServer({ id: "echoing", name: "Echoing", enabled: true, transport: "stdio", command: "node",
    args: ["-e", "console.error('started with ' + process.argv.slice(1).join(' ')); process.exit(1);", "--", "--api-key=Sup3rSecretValue99"] });
  await assert.rejects(listMcpTools("echoing"), error => {
    assert.ok(!error.message.includes("Sup3rSecretValue99"), error.message);
    assert.match(error.message, /started with .*--api-key=\[redacted\]/);
    return true;
  });
});

test("the agent may not register a key in an address or in arguments, and may reference a variable", () => {
  const root = setup();
  const stdio = args => ({ id: "remote", name: "Remote", transport: "stdio", command: "npx", args, required_env: ["AUTH_TOKEN"] });
  assert.throws(() => mcpSetupPlan(stdio(["-y", "mcp-remote", "https://remote.example/mcp", "--header", `Authorization: Bearer ${bearer}`]), root), /credentials in the server's address or arguments/);
  assert.throws(() => mcpSetupPlan({ id: "hosted", name: "Hosted", transport: "http", url: `https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp` }, root), /credentials/);
  const plan = mcpSetupPlan(stdio(["-y", "mcp-remote", "https://remote.example/mcp", "--header", "Authorization: Bearer ${AUTH_TOKEN}"]), root);
  assert.deepEqual(plan.server.args.at(-1), "Authorization: Bearer ${AUTH_TOKEN}");
});
