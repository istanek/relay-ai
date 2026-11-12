import test from "node:test";
import assert from "node:assert/strict";
import { getTailscaleStatus, normalizeTailscaleStatus, tailscaleExecutableCandidates } from "../lib/models/tailscale.ts";

const installed = "C:\\Program Files\\Tailscale\\tailscale.exe";
const runtime = { platform: "win32", cwd: "C:\\Code\\spark-chat", env: { ProgramFiles: "C:\\Program Files", PATH: "" } };
const peer = (name = "spark", address = "100.82.1.2", extra = {}) => ({ HostName: name, DNSName: `${name}.sample-tailnet.ts.net.`, TailscaleIPs: [address], Online: true, ...extra });
const running = (extra = {}) => ({ BackendState: "Running", Self: peer("local", "100.82.1.1"), Peer: { "nodekey:peer-key": peer() }, ...extra });
const inspect = (run, overrides = {}) => getTailscaleStatus({ ...runtime, probe: candidate => candidate === installed ? candidate : null, run, ...overrides });

test("Tailscale executes only fixed local status arguments with a hidden bounded process", async () => {
  const calls = [];
  const status = await inspect(async (...args) => { calls.push(args); return JSON.stringify(running()); });
  assert.equal(status.state, "connected"); assert.equal(status.peers[0].name, "spark");
  assert.equal(calls.length, 1);
  const [executable, args, options] = calls[0];
  assert.equal(executable, installed); assert.deepEqual(args, ["status", "--json"]);
  assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
  assert.equal(options.encoding, "utf8"); assert.equal(options.cwd, "C:\\Program Files\\Tailscale");
  assert.ok(options.timeout > 0 && options.timeout <= 10000);
  assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 4 * 1024 * 1024);
});

test("Windows discovery prioritizes installed native paths and excludes project or relative executables", () => {
  const candidates = tailscaleExecutableCandidates("win32", {
    ProgramW6432: "C:\\Native Programs", ProgramFiles: "C:\\Emulated Programs", "ProgramFiles(x86)": "C:\\32bit Programs",
    pAtH: ';.;relative;C:relative;\\rooted;C:\\Code\\spark-chat;C:\\Code\\spark-chat\\bin;"D:\\Custom Tools";\\\\server\\share;\\\\?\\C:\\device;D:\\Custom Tools;C:\\inva|id',
  }, runtime.cwd);
  assert.equal(candidates[0], "C:\\Native Programs\\Tailscale\\tailscale.exe");
  assert.equal(candidates[1], "C:\\Emulated Programs\\Tailscale\\tailscale.exe");
  assert.equal(candidates.filter(value => value === "D:\\Custom Tools\\tailscale.exe").length, 1);
  assert.ok(candidates.every(value => /^[A-Z]:\\/.test(value)));
  assert.ok(candidates.every(value => !value.includes("spark-chat") && !value.includes("relative") && !value.includes("device") && !value.includes("inva|id")));
});

test("Unix discovery supports installed CLI locations without consulting relative PATH entries", () => {
  const candidates = tailscaleExecutableCandidates("linux", { PATH: ".:/work/project:/work/project/bin:/custom/bin:/usr/bin:relative" }, "/work/project");
  assert.ok(candidates.includes("/usr/bin/tailscale")); assert.ok(candidates.includes("/custom/bin/tailscale"));
  assert.ok(candidates.every(value => value.startsWith("/") && !value.startsWith("/work/project/") && !value.includes("relative")));
  const mac = tailscaleExecutableCandidates("darwin", {}, "/work/project");
  assert.ok(mac.includes("/Applications/Tailscale.app/Contents/MacOS/Tailscale"));
  assert.ok(mac.includes("/opt/homebrew/bin/tailscale"));
});

test("Missing installation and symlinks back to the project never run a lookalike CLI", async () => {
  let commands = 0;
  const run = async () => { commands++; throw Error("Must not execute"); };
  assert.equal((await inspect(run, { probe: () => null })).state, "not_installed");
  assert.equal((await inspect(run, { probe: () => runtime.cwd + "\\tailscale.exe" })).state, "not_installed");
  assert.equal((await inspect(run, { probe: () => "\\\\server\\tailscale.exe" })).state, "not_installed");
  assert.equal((await inspect(run, { probe: () => { throw Error("Access denied with sensitive detail"); } })).state, "not_installed");
  assert.equal(commands, 0);
});

test("Status exposes only bounded display and connection fields, excluding identities and secrets", () => {
  const status = normalizeTailscaleStatus(running({
    AuthURL: "https://login.example/secret-auth-token", User: { 99: { LoginName: "private@example.test", ProfilePicURL: "https://private.example/photo" } },
    CurrentTailnet: { Name: "private@example.test" }, Health: ["raw health secret"], CertDomains: ["internal-cert-domain"],
    Self: peer("local", "100.82.1.1", { PublicKey: "nodekey:self-secret", UserID: 99 }),
    Peer: { "nodekey:private-key": peer("Spark\u0000\u202e", "100.82.1.2", { DNSName: "spark.sample-tailnet.ts.net.", ID: "private-node-id", PublicKey: "private-key", UserID: 99,
      Addrs: ["198.51.100.10:4444"], PeerAPIURL: ["http://secret.example"] }) },
  }));
  assert.equal(status.peers[0].name, "Spark"); assert.equal(status.peers[0].dnsName, "spark.sample-tailnet.ts.net");
  assert.deepEqual(Object.keys(status.peers[0]).sort(), ["addresses", "dnsName", "id", "name", "online"]);
  assert.match(status.peers[0].id, /^[a-f0-9]{24}$/);
  for (const secret of ["secret", "private", "AuthURL", "UserID", "PublicKey", "198.51.100", "CertDomains"]) assert.ok(!JSON.stringify(status).includes(secret), secret);
});

test("Peer online status stays unknown unless the CLI explicitly supplies a boolean", () => {
  const status = normalizeTailscaleStatus(running({ Peer: {
    a: peer("offline", "100.82.1.3", { Online: false }),
    b: peer("unknown", "100.82.1.4", { Online: undefined }),
    c: peer("string", "100.82.1.5", { Online: "true" }),
    d: peer(),
  } }));
  assert.deepEqual(status.peers.map(value => value.online), [true, null, null, false]);
  assert.match(status.message, /test.*model server separately/);
});

test("Userspace networking is reported without claiming model endpoints are reachable", () => {
  const status = normalizeTailscaleStatus(running({ TUN: false }));
  assert.equal(status.state, "connected"); assert.equal(status.peers.length, 1);
  assert.match(status.message, /userspace mode/); assert.match(status.message, /configured network proxy/);
});

test("Unusable host strings and address injection cannot become peer connection addresses", () => {
  const status = normalizeTailscaleStatus(running({ Peer: {
    valid: peer("valid", "100.82.1.3", { DNSName: "VALID.sample-tailnet.ts.net.", TailscaleIPs: ["100.82.1.3", "100.82.1.3", "fd7a:115c:a1e0::1"] }),
    bad: peer("bad", "x", { DNSName: "https://user:secret@example.test/path", TailscaleIPs: ["100.1.1.1:8080", "[::1]", "fe80::1%eth0", "100.1.1.2/32", ";whoami", "100.1.1.2\n"] }),
    self: peer("local", "100.82.1.1"),
    malformed: "not a peer",
  } }));
  assert.equal(status.peers.length, 1);
  assert.deepEqual(status.peers[0].addresses, ["100.82.1.3", "fd7a:115c:a1e0::1"]);
  assert.equal(status.peers[0].dnsName, "valid.sample-tailnet.ts.net");
});

test("Stopped, login and unknown states never expose stale peer lists", () => {
  for (const [BackendState, expected] of [["Stopped", "stopped"], ["NeedsLogin", "needs_login"], ["NeedsMachineAuth", "needs_login"], ["Starting", "unavailable"], ["NoState", "unavailable"], ["future-state", "unavailable"]]) {
    const status = normalizeTailscaleStatus(running({ BackendState }));
    assert.equal(status.state, expected, BackendState); assert.deepEqual(status.peers, []); assert.equal(status.self, undefined);
  }
  for (const value of [null, [], "Running", 1, {}, { BackendState: "Running", Peer: [] }]) {
    const status = normalizeTailscaleStatus(value); assert.deepEqual(status.peers, []);
    assert.equal(status.state, value?.BackendState === "Running" ? "connected" : "unavailable");
  }
});

test("Timeouts, daemon failures, oversized status and malformed JSON produce safe unavailable diagnostics", async () => {
  for (const run of [
    async () => { throw Object.assign(new Error("secret authentication URL https://example/token"), { code: "ETIMEDOUT", stderr: "private account" }); },
    async () => "{invalid secret status}",
    async () => " ".repeat(4 * 1024 * 1024 + 1),
  ]) {
    const status = await inspect(run);
    assert.equal(status.state, "unavailable"); assert.deepEqual(status.peers, []);
    assert.doesNotMatch(JSON.stringify(status), /secret|private|example\/token/);
  }
});

test("Large tailnets are bounded and report omitted peers; duplicate nodes do not consume slots", () => {
  const Peer = Object.fromEntries(Array.from({ length: 202 }, (_, index) => [`key${index}`, peer(`device-${index}`, `100.82.1.${index + 2}`)]));
  const status = normalizeTailscaleStatus(running({ Peer }));
  assert.equal(status.peers.length, 200); assert.equal(status.peersTruncated, true);
  const duplicates = normalizeTailscaleStatus(running({ Peer: { a: peer(), b: peer(), c: peer("other", "100.82.1.3") } }));
  assert.equal(duplicates.peers.length, 2); assert.equal(duplicates.peersTruncated, undefined);
});

test("Peer display fields remain bounded even when local daemon data is unusual", () => {
  const status = normalizeTailscaleStatus(running({ Peer: { a: peer("x".repeat(1000), "100.82.1.2", {
    DNSName: "x".repeat(254), TailscaleIPs: Array.from({ length: 1000 }, (_, index) => `100.82.${Math.floor(index / 200)}.${index % 200 + 1}`),
  }) } }));
  assert.equal(status.peers.length, 1); assert.equal(status.peers[0].name.length, 160);
  assert.equal(status.peers[0].dnsName, ""); assert.equal(status.peers[0].addresses.length, 8);
});
