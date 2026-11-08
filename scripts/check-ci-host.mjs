// Read-only host checks, plus one JSON proof in tests/.tmp. No installs, network,
// runner registration, service changes, app launch or access to application data.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { machine, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const normalizeArch = value => ({ ARM64: "arm64", arm64: "arm64", aarch64: "arm64", AMD64: "x64", x64: "x64", x86_64: "x64" })[value] || "unknown";

export function peArchitecture(bytes) {
  if (bytes.length < 64 || bytes.toString("ascii", 0, 2) !== "MZ") return "unknown";
  const offset = bytes.readUInt32LE(0x3c);
  if (offset + 24 > bytes.length || bytes.readUInt32LE(offset) !== 0x4550) return "unknown";
  return ({ 0xaa64: "arm64", 0x8664: "x64", 0x14c: "ia32" })[bytes.readUInt16LE(offset + 4)] || "unknown";
}

export function hostIssues(host, expected = { platform: "win32", arch: "arm64" }) {
  const issues = [];
  const [major, minor] = host.nodeVersion.replace(/^v/, "").split(".").map(Number);
  if (!Number.isInteger(major) || major < 22 || (major === 22 && minor < 13)) issues.push("Node.js 22.13.0 or newer is required.");
  if (!["arm64", "x64"].includes(expected.arch) || !["win32", "darwin", "linux"].includes(expected.platform)) issues.push("Expected host must be Windows, macOS or Linux, arm64 or x64.");
  if (host.platform !== expected.platform) issues.push(`Expected ${expected.platform}, found ${host.platform}.`);
  if (host.nodeArch !== expected.arch) issues.push(`Expected native ${expected.arch} Node.js, found ${host.nodeArch}. Fix the runner account's PATH.`);
  if (host.hardwareArch !== expected.arch) issues.push(`Expected ${expected.arch} hardware, found ${host.hardwareArch}; emulated execution does not satisfy native verification.`);
  if (host.platform === "win32" && host.nodeBinaryArch !== expected.arch) issues.push(`Node executable PE architecture is ${host.nodeBinaryArch}, expected ${expected.arch}.`);
  if (host.runnerExecutableArch && host.runnerExecutableArch !== `${expected.platform === "win32" ? "windows" : expected.platform}/${expected.arch === "x64" ? "amd64" : expected.arch}`) {
    issues.push(`Runner executable architecture ${host.runnerExecutableArch} does not match the native host requirement.`);
  }
  if (!host.git) issues.push("Git is unavailable to the runner account.");
  if (host.platform === "win32" && !host.powershell) issues.push("Windows PowerShell is unavailable; command and Job Object tests require it.");
  return issues;
}

function readCommand(executable, args) {
  const result = spawnSync(executable, args, { encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 });
  return !result.error && result.status === 0 ? result.stdout.trim() : null;
}

export async function checkHost(options = {}) {
  const expected = { platform: options.platform || "win32", arch: options.arch || "arm64" };
  let hardwareArch = normalizeArch(machine()), powershell = null;
  if (process.platform === "win32") {
    // os.machine() is "unknown" on some native ARM64 Windows Node builds. CIM
    // identifies the actual processor, unlike the architecture of an emulated process.
    const shell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    powershell = readCommand(shell, ["-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"]);
    const cpu = readCommand(shell, ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Architecture"]);
    hardwareArch = ({ 12: "arm64", 9: "x64", 0: "ia32" })[cpu] || hardwareArch;
  }
  if (process.platform === "darwin" && readCommand("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"]) === "1") hardwareArch = "arm64";
  const host = {
    platform: process.platform, osRelease: release(), hardwareArch,
    nodeVersion: process.version, nodeArch: process.arch,
    nodeBinaryArch: process.platform === "win32" ? peArchitecture(readFileSync(process.execPath)) : null,
    runnerExecutableArch: process.env.CI_RUNNER_EXECUTABLE_ARCH || null,
    git: readCommand("git", ["--version"]), powershell,
  };
  const proof = {
    schemaVersion: 1, checkedAt: new Date().toISOString(), expected, host,
    commit: process.env.CI_COMMIT_SHA || null,
    packageTarget: process.env.BUILD_ARCH || null,
    nativeHostVerified: false, nativeModules: { requested: Boolean(options.nativeModules), passed: false },
    packagedApplicationLaunched: false,
    limitations: ["Host/module checks do not establish packaged Electron startup or native execution of a different target architecture."],
    issues: hostIssues(host, expected), passed: false,
  };
  proof.nativeHostVerified = proof.issues.length === 0;
  if (options.nativeModules && proof.nativeHostVerified) {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(":memory:");
      try {
        if (db.prepare("SELECT 1 AS ok").get().ok !== 1) throw new Error("SQLite smoke failed.");
      } finally { db.close(); }
      const { createCanvas } = await import("@napi-rs/canvas");
      const png = createCanvas(2, 2).toBuffer("image/png");
      const { default: sharp } = await import("sharp");
      const metadata = await sharp(png).metadata();
      if (metadata.width !== 2 || metadata.height !== 2 || metadata.format !== "png") throw new Error("Canvas/sharp smoke failed.");
      proof.nativeModules = { requested: true, passed: true, sqlite: true, canvas: true, sharp: true };
    } catch (error) { proof.issues.push(`Native module loading failed: ${error.message}`); }
  }
  proof.passed = proof.issues.length === 0;
  return proof;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split("=")[1];
  const proof = await checkHost({ arch: option("expected-arch"), platform: option("expected-platform"), nativeModules: process.argv.includes("--native-modules") });
  const output = join(root, "tests", ".tmp", "ci-host-proof.json");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(proof, null, 2) + "\n");
  console.log(JSON.stringify(proof, null, 2));
  if (!proof.passed) process.exitCode = 1;
}
