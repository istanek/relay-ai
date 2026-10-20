import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeExtensionArchive, extensionFiles } from '../electron/chrome-extension-package.js';
import { tempWorkspace } from './helpers.mjs';

test('download ZIP contains the complete self-contained extension and no profile files',()=>{
  const folder=new URL('../extensions/relay-tab/',import.meta.url), zip=chromeExtensionArchive(fileURLToPath(folder));
  const end=zip.length-22;assert.equal(zip.readUInt32LE(end),0x06054b50);assert.equal(zip.readUInt16LE(end+10),extensionFiles.length);
  let offset=zip.readUInt32LE(end+16);const names=[];
  while(offset<end){
    assert.equal(zip.readUInt32LE(offset),0x02014b50);
    const length=zip.readUInt16LE(offset+28),name=zip.subarray(offset+46,offset+46+length).toString();names.push(name);
    const local=zip.readUInt32LE(offset+42),size=zip.readUInt32LE(offset+24),start=local+30+zip.readUInt16LE(local+26);
    assert.deepEqual(zip.subarray(start,start+size),readFileSync(new URL(name,folder)));
    offset+=46+length;
  }
  assert.deepEqual(names,extensionFiles);
  const manifest=JSON.parse(readFileSync(new URL('manifest.json',folder)));
  assert.equal(manifest.background.type,'module');assert.ok(names.includes('client.js'));
  assert.deepEqual(manifest.permissions,['debugger','activeTab','storage','tabs','alarms']);assert.equal(manifest.externally_connectable,undefined);
  assert.equal(manifest.content_scripts,undefined);
});
test('archive cannot incorporate a missing or oversized extension asset',()=>{
  const temp=tempWorkspace();
  try{
    assert.throws(()=>chromeExtensionArchive(temp.path));
    for(const name of extensionFiles)writeFileSync(join(temp.path,name),'fixture');
    writeFileSync(join(temp.path,'config.env'),'DO_NOT_INCLUDE');
    assert.equal(chromeExtensionArchive(temp.path).includes(Buffer.from('DO_NOT_INCLUDE')),false);
    writeFileSync(join(temp.path,extensionFiles[0]),Buffer.alloc(256001));assert.throws(()=>chromeExtensionArchive(temp.path),/unavailable/);
  }finally{temp.cleanup();}
});
