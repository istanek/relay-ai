import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const source = resolve(process.argv[2]), build = process.argv[3];
for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) assert.equal(existsSync(join(source, name)), false);
const profile = mkdtempSync(join(tmpdir(), 'relay-launch-proof-')), logs = join(profile, 'logs');
mkdirSync(logs);
writeFileSync(join(profile, 'config.env'), 'LLM_ENDPOINTS=fixture\nLLM_FIXTURE_URL=http://127.0.0.1:9/v1\nOLLAMA_LAN_DISCOVERY=false\nTYPESAFE_ENABLED=false\nAGENT_AUTO_LEARN=false\n');
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|IMAGE_GENERATOR_|OLLAMA_|MCP_|GOOGLE_|NEXT_|__NEXT_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_LOG_DIR: logs, SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'), LLAMA_MODEL_DIRS: join(profile, 'no-models'), SPARK_DEFAULT_TEAM: 'presets' });
let pid;
try {
  const started = Date.now();
  const launcher = spawn(process.execPath, [join(source, 'scripts/start-local-fix.mjs')], { cwd: source, env, stdio: 'ignore', windowsHide: true });
  const code = await new Promise((resolve, reject) => { launcher.once('error', reject); launcher.once('exit', resolve); });
  assert.equal(code, 0); assert.ok(Date.now() - started < 15000, 'Launcher must exit independently of the app.');
  const path = join(logs, 'spark-chat.log'), deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const entries = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    pid = entries.find(entry => entry.event === 'app.started')?.pid;
    if (pid) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Detached app must finish starting.');
  await new Promise(resolve => setTimeout(resolve, 2000));
  process.kill(pid, 0);
  console.log('PASS: preview launcher exited; isolated Relay AI remained running.');
} finally {
  if (Number.isSafeInteger(pid) && pid > 0) execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}
