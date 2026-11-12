import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb } from "../lib/storage/db.ts";
import { disconnectMcp, listMcpTools, mcpServers, publicMcpServers, saveMcpServer } from "../lib/integrations/mcpServers.ts";
import { mcpSetupPlan } from "../lib/integrations/mcpSetup.ts";
import { credentialFragments, knownSecretValues, maskKnownSecrets, openSealed, sealCredentials, sealedValues } from "../lib/security/secretValues.ts";

/**
 * A key typed into an MCP server's address or arguments rather than its token or env (2026-10-21). Those values are
 * masked wherever text leaves the process, cut out and shown as placeholders in Settings, kept in the encrypted store in
 * the desktop app (tests/keys-at-rest.test.mjs), and the agent may not register them.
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
  // `--api-key-env` itself is still refused by the older, stricter argument rule in lib/integrations/mcpSetup.ts.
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

/** Ids in the order values are named, so the placeholders below can be written out. */
const numbered = () => { const ids = new Map(); return value => { if (!ids.has(value)) ids.set(value, (ids.size + 1).toString(16).padStart(8, "0")); return ids.get(value); }; };

test("a key is cut out exactly as written, a placeholder stands in its place, and putting it back restores every byte", () => {
  const url = `https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp?api_key=${encodeURIComponent("abc+def/ghi=")}&mode=fast`;
  const args = ["-y", "mcp-remote", "https://remote.example/mcp", "--header", `Authorization: Bearer ${bearer}`, "--api-key", "supersecretvalue1", `OPENAI_API_KEY=${bearer}`];
  const sealed = sealCredentials(url, args, numbered());
  // The key in the query is cut as written, percent-encoded; `Bearer` stays, so Settings still shows what the header is.
  assert.equal(sealed.url, "https://mcp.zapier.example/api/mcp/s/saved-secret-00000001/mcp?api_key=saved-secret-00000002&mode=fast");
  assert.deepEqual(sealed.args, ["-y", "mcp-remote", "https://remote.example/mcp", "--header", "Authorization: Bearer saved-secret-00000003", "--api-key", "saved-secret-00000004", "OPENAI_API_KEY=saved-secret-00000003"]);
  assert.deepEqual(sealed.values, { "00000001": pathKey, "00000002": "abc%2Bdef%2Fghi%3D", "00000003": bearer, "00000004": "supersecretvalue1" });
  assert.deepEqual(credentialFragments(sealed.url, sealed.args), [], "a placeholder is no key");
  assert.deepEqual(sealCredentials(sealed.url, sealed.args, numbered()), { url: sealed.url, args: sealed.args, values: {} }, "and sealing again cuts nothing more");
  assert.deepEqual([sealed.url, ...sealed.args].map(text => openSealed(text, sealed.values).text), [url, ...args]);
  // A placeholder the values lack stays as it is and is named.
  assert.deepEqual(openSealed("Bearer saved-secret-0000000f", sealed.values), { text: "Bearer saved-secret-0000000f", unresolved: ["0000000f"] });
  // What each placeholder stands for, read off the same string with the key in place (a save after the OS store went away).
  assert.deepEqual(sealedValues(sealed.args[7], args[7]), { "00000003": bearer });
  assert.equal(sealedValues(sealed.args[4], "Authorization: Basic other"), null);
  // Nothing to cut: the same strings and no values.
  assert.deepEqual(sealCredentials("https://mcp.notion.example/mcp", ["-y", "@modelcontextprotocol/server-filesystem", "C:\Users\me"], numbered()),
    { url: "https://mcp.notion.example/mcp", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\Users\me"], values: {} });
  // A key written in a form the address parser does not give back (lower-case percent-encoding) takes its whole string along.
  const odd = "https://server.example/mcp?access_token=abcd1234%2befgh";
  assert.deepEqual(sealCredentials(odd, [], numbered()), { url: "saved-secret-00000001", args: [], values: { "00000001": odd } });
});

test("Settings is shown placeholders, and what it sends back keeps, replaces or refuses each key", async () => {
  setup();
  const url = `https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp`, args = ["-y", "mcp-remote", "https://remote.example/mcp", "--header", `Authorization: Bearer ${bearer}`];
  await saveMcpServer({ id: "hosted", name: "Hosted", enabled: true, transport: "http", url, args: [] });
  await saveMcpServer({ id: "remote", name: "Remote", enabled: true, transport: "stdio", command: "npx", args });
  const shown = () => Object.fromEntries(publicMcpServers().map(server => [server.id, server]));
  const before = shown();
  assert.ok(!JSON.stringify(before).includes(pathKey) && !JSON.stringify(before).includes(bearer), "Settings never sees a key");
  assert.match(before.hosted.url, /^https:\/\/mcp\.zapier\.example\/api\/mcp\/s\/saved-secret-[0-9a-f]{8}\/mcp$/);
  assert.match(before.remote.args[4], /^Authorization: Bearer saved-secret-[0-9a-f]{8}$/);
  assert.deepEqual(shown(), before, "the same placeholders on every read");

  // Saved back as shown: the keys are what they were.
  await saveMcpServer({ ...before.hosted, name: "Hosted renamed" });
  await saveMcpServer({ ...before.remote, name: "Remote renamed" });
  assert.deepEqual(mcpServers().map(server => [server.name, server.url, server.args]), [["Hosted renamed", url, []], ["Remote renamed", "", args]]);
  // A key typed over its placeholder replaces it; an argument added beside it leaves it alone.
  const replaced = [...args.slice(0, 4), "Authorization: Bearer sk-live-replaced0001", "--verbose"];
  await saveMcpServer({ ...shown().remote, args: [...replaced.slice(0, 4), replaced[4], "--verbose"] });
  assert.deepEqual(mcpServers().find(server => server.id === "remote").args, replaced);
  await saveMcpServer({ ...shown().remote, args: [...shown().remote.args, "--debug"] });
  assert.deepEqual(mcpServers().find(server => server.id === "remote").args, [...replaced, "--debug"]);

  // A form left open across that change sends a placeholder that stands for nothing now: refused, never saved as text.
  await assert.rejects(saveMcpServer({ ...before.remote }), /not recognised/);
  // A key kept in the address does not follow it to another server.
  await assert.rejects(saveMcpServer({ ...shown().hosted, url: shown().hosted.url.replace("mcp.zapier.example", "elsewhere.example") }), /Server address changed/);
  // A create (the agent's way in) has no saved server for a placeholder to stand for.
  await assert.rejects(saveMcpServer({ id: "planted", name: "Planted", enabled: true, transport: "stdio", command: "npx", args: ["-y", "some-server", shown().hosted.url] }, true), /not recognised/);
  assert.deepEqual(mcpServers().map(server => server.id), ["hosted", "remote"]);
  assert.equal(mcpServers()[0].url, url);
});

// Review of 2026-10-21: the address rule counted only a key that opened. One the encrypted store did not open at this
// start (a store kept aside) could be moved to another address, and when the store opened again at a later start the
// key went there without ever being typed for it. An unopened token's marker always counted.
test("a key in the URL that did not open is not moved to another address either", async () => {
  setup();
  const url = "https://mcp.zapier.example/api/mcp/s/saved-secret-0123abcd/mcp";
  process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ id: "hosted", name: "Hosted", enabled: true, transport: "http", url, command: "", args: [], cwd: "", env: {}, token: "" }])).toString("base64");
  const shown = publicMcpServers()[0];
  assert.equal(shown.url, url, "the placeholder as config.env has it: there is no key behind it to show");
  await assert.rejects(saveMcpServer({ ...shown, url: url.replace("mcp.zapier.example", "elsewhere.example") }), /Server address changed\. Type the key in its URL again/);
  assert.equal(mcpServers()[0].url, url);
  // The same address, or another path on it, keeps the placeholder for the key to open there.
  await saveMcpServer({ ...shown, name: "Renamed", url: `${url}?mode=fast` });
  assert.deepEqual(mcpServers().map(server => [server.name, server.url]), [["Renamed", `${url}?mode=fast`]]);
});

// Review of 2026-10-21: the Settings note said every key in a stdio server's arguments is kept encrypted.
test("the Settings note says which keys in the arguments are kept, and that one in a plain URL argument is not", () => {
  const args = ["-y", "mcp-remote", `https://mcp.zapier.example/api/mcp/s/${pathKey}/mcp`];
  assert.deepEqual(credentialFragments("", args), [], "a key in a URL argument no credential flag names is not found");
  assert.deepEqual(sealCredentials("", args, numbered()).args, args, "so it is not cut out and stays plain text");
  const source = readFileSync(new URL("../app/IntegrationsSettings.tsx", import.meta.url), "utf8");
  const note = /Put keys in Environment[^<]*/.exec(source)?.[0] ?? "";
  assert.match(note, /One inside a plain URL argument is not recognised and stays plain text/);
  assert.match(note, /--api-key or --token, in NAME_KEY=… or in an Authorization header is kept the same way/);
  assert.doesNotMatch(note, /A key in the arguments is kept/);
});

test("a key written percent-encoded in an address is masked as written, in the log and in a server's own error output", async () => {
  setup();
  // What credentialFragments finds is the decoded key; the text that reaches a log or stderr is the encoded one.
  const encoded = encodeURIComponent("abc+def/ghi=jkl");
  await saveMcpServer({ id: "encoded", name: "Encoded", enabled: true, transport: "stdio", command: "node",
    args: ["-e", "console.error('started with ' + process.argv.slice(1).join(' ')); process.exit(1);", "--", `--auth-url=https://auth.example.com/?api_key=${encoded}`] });
  assert.equal(maskKnownSecrets(`opened https://auth.example.com/?api_key=${encoded}`), "opened https://auth.example.com/?api_key=[redacted]");
  await assert.rejects(listMcpTools("encoded"), error => {
    assert.ok(!error.message.includes(encoded), error.message);
    assert.match(error.message, /api_key=\[redacted\]/);
    return true;
  });
});
