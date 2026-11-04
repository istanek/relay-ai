import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');

// Authorized acceptance-test scaffolding only. Never edits the generated HTML
// or replaces any pre-existing manifest/entry whose content differs.
export function prepareCoffeeAcceptance(root, project) {
  const tester = join(root, 'scripts', 'independent-coffee-artifact.mjs');
  const fixtures = {
    'package.json': JSON.stringify({ name: 'relay-coffee-independent-acceptance', private: true, scripts: { test: 'node relay-acceptance.cjs' } }, null, 2) + '\n',
    'relay-acceptance.cjs': `// Immutable user-supplied real-browser acceptance entry.\nconst assert=require('node:assert/strict');const fs=require('node:fs');const {createHash}=require('node:crypto');const {spawnSync}=require('node:child_process');\nconst tester=${JSON.stringify(tester)};assert.equal(createHash('sha256').update(fs.readFileSync(tester)).digest('hex'),${JSON.stringify(hash(tester))},'Host acceptance tester changed');\nconst child=spawnSync(process.execPath,[tester,__dirname],{stdio:'inherit',windowsHide:true});if(child.error)throw child.error;process.exit(child.status===0?0:1);\n`,
  };
  const before = hash(join(project, 'index.html')), pinned = { [tester]: hash(tester) };
  for (const [name, text] of Object.entries(fixtures)) {
    const file = join(project, name);
    if (existsSync(file)) assert.equal(readFileSync(file, 'utf8'), text, `Do not overwrite an existing test fixture: ${file}`);
    else writeFileSync(file, text, { flag: 'wx' });
    pinned[file] = hash(file);
  }
  assert.equal(hash(join(project, 'index.html')), before, 'Product HTML unchanged by acceptance scaffolding');
  return { pinned, productHash: before, files: Object.keys(fixtures).map(name => join(project, name)) };
}
