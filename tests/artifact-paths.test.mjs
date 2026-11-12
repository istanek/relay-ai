import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { uniqueArtifactPaths } from '../lib/review/artifactPaths.ts';
import { artifactManifest, independentArtifactChecks } from '../lib/review/artifactVerification.ts';
import { tempWorkspace } from './helpers.mjs';

function aliasedWorkspace(t) {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const root = join(temp.path, 'actual'), alias = join(temp.path, 'alias');
  mkdirSync(root); symlinkSync(root, alias, 'junction');
  writeFileSync(join(root, 'config.json'), '{"retries":4}');
  return { root, alias, temp };
}

test('artifact verification accepts a workspace alias and retains relative file identities', async t => {
  const { root, alias } = aliasedWorkspace(t);
  const paths = uniqueArtifactPaths(['config.json', './config.json', join(alias, 'config.json')], alias);
  assert.deepEqual(paths, ['config.json']);
  assert.deepEqual(artifactManifest(paths, alias), artifactManifest(['config.json'], root));
  const checks = await independentArtifactChecks(paths, alias);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].passed, true);
});

test('canonical workspace identities still reject files linked outside the workspace', t => {
  const { alias, root, temp } = aliasedWorkspace(t);
  const outside = join(temp.path, 'outside'); mkdirSync(outside);
  writeFileSync(join(outside, 'config.json'), '{}');
  symlinkSync(outside, join(root, 'escape'), 'junction');
  assert.throws(() => uniqueArtifactPaths(['escape/config.json'], alias), /outside the workspace/);
  assert.throws(() => uniqueArtifactPaths(['../outside/config.json'], alias), /outside the workspace/);
});

test('a missing artifact under an aliased workspace keeps its path and fails verification', t => {
  const { alias } = aliasedWorkspace(t);
  assert.deepEqual(uniqueArtifactPaths(['missing.json', './missing.json'], alias), ['missing.json']);
  assert.throws(() => artifactManifest(['missing.json'], alias), /ENOENT/);
});
