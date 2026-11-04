import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempWorkspace } from './helpers.mjs';

for (const mode of ['acceptance', 'project']) test(`${mode} verification retains an unresolved live process identity and never starts later checkers (settlement fault injection)`, { timeout: 45000 }, async () => {
  const workspace = tempWorkspace();
  try {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './tests/register.mjs', 'tests/fixtures/verification-termination-run.mjs', mode, workspace.path],
      { cwd: resolve('.'), windowsHide: true, env: { ...process.env, SPARK_CHAT_DB: join(workspace.path, 'verification.db'), SPARK_CHAT_CONFIG_FILE: join(workspace.path, 'config.env'),
        SPARK_AGENT_HOME: join(workspace.path, 'agent'), TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', AGENT_WRITER_WAIT_MS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    assert.equal(code, 0, output);
    const proof = JSON.parse(readFileSync(join(workspace.path, 'proof.json'), 'utf8'));
    assert.equal(proof.processIdentityPreserved, true); assert.equal(proof.laterCheckerStarted, false);
    writeFileSync(resolve(`tests/.tmp/verification-${mode}-termination-proof.json`), JSON.stringify(proof, null, 2));
  } finally { workspace.cleanup(); }
});
