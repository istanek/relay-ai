import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { addMessage, addObservation, closeDb, createConversation, listObservations } from '../lib/storage/db.ts';
import { archiveIfLarge, recall, withHandle, messageObservationHandle, project } from '../lib/prompt/observations.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { observeProgress } from '../lib/agent/runLoopDispatch.ts';
import { RunProgress } from '../lib/agent/runProgress.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';
const initial={...process.env},cleanups=[];
afterEach(()=>{closeDb();for(const cleanup of cleanups.splice(0))cleanup();
 for(const key of Object.keys(process.env))if(!(key in initial))delete process.env[key];Object.assign(process.env,initial);});
function setup(){const temp=tempWorkspace();cleanups.push(()=>temp.cleanup());useProvider('http://127.0.0.1:1/v1');
 const chat=createConversation('Receipt recall'),other=createConversation('Other chat');
 return {temp,chat,other,record:(content,state='done',role='tool')=>addMessage(chat.id,role,content,{name:'read_file',state})};}

test('a short exact tool receipt recalls original historical bytes through the normal tool without cross-chat access',async()=>{
 const s=setup(),content=JSON.stringify({path:'source.txt',content:'Recorded original, not a fresh filesystem read.'});
 const row=s.record(content),context={conversationId:s.chat.id,workspace:s.temp.path};
 const outcome=await executeTool('obs_recall',{handle:row.id},context);
 assert.equal(outcome.result.text,content);assert.equal(outcome.result.tool,'read_file');assert.equal(outcome.result.pages,1);
 assert.equal(outcome.result.handle,messageObservationHandle(s.chat.id,row.id,content));
 assert.deepEqual(recall(row.id,1,s.chat.id),recall(outcome.result.handle,1,s.chat.id));
 assert.equal(listObservations(s.chat.id).length,1,'Aliases reuse one archive');
 assert.equal(recall(row.id,1,s.other.id),null);assert.equal(recall(outcome.result.handle,1,s.other.id),null);
 assert.equal(recall(row.id,1),null,'Receipt resolution requires a conversation boundary');
 assert.equal(recall('invented-receipt',1,s.chat.id),null);
 for(const state of ['running','rejected','stopped'])assert.equal(recall(s.record(content,state).id,1,s.chat.id),null);
 assert.equal(recall(s.record(content,'done','assistant').id,1,s.chat.id),null);
 const failed=s.record(JSON.stringify({error:'Original tool failed'}),'error');
 assert.equal(JSON.parse(recall(failed.id,1,s.chat.id).text).error,'Original tool failed','Failure remains failure evidence');
});

test('a receipt alias reuses packed archives and exact UTF-8 paging, including on-demand message archives',()=>{
 const s=setup(),content=JSON.stringify({path:'long.txt',content:'Žluťoučký 🛰️ 原始 evidence\n'.repeat(900)});
 const archived=archiveIfLarge(s.chat.id,'read_file',content,3),row=s.record(withHandle(content,archived.handle));
 const first=recall(row.id,1,s.chat.id);assert.equal(first.handle,archived.handle);
 assert.equal(Array.from({length:first.pages},(_,index)=>recall(row.id,index+1,s.chat.id).text).join(''),content);
 const short=JSON.stringify({content:'On-demand source'}),packedRow=s.record(short),canonical=messageObservationHandle(s.chat.id,packedRow.id,short);
 addObservation({handle:canonical,conversation_id:s.chat.id,tool:'read_file',content:short,bytes:Buffer.byteLength(short),first_request:5});
 const before=listObservations(s.chat.id).length;
 assert.equal(recall(packedRow.id,1,s.chat.id).handle,canonical);assert.equal(listObservations(s.chat.id).length,before);
 const foreign='obs_foreign';addObservation({handle:foreign,conversation_id:s.other.id,tool:'read_file',content:short,bytes:Buffer.byteLength(short),first_request:0});
 assert.equal(recall(s.record(withHandle(short,foreign)).id,1,s.chat.id),null,'A marker cannot escape the chat boundary');
});

test('receipt and archive aliases share source-page progress; switching IDs cannot renew an inspection loop',()=>{
 const s=setup(),content=JSON.stringify({path:'source.txt',sha256:createHash('sha256').update('same source').digest('hex'),startLine:1,content:'same source'});
 const row=s.record(content),progress=new RunProgress(),ctx={conversationId:s.chat.id,progress,emit:()=>{}};
 const result=recall(row.id,1,s.chat.id);
 observeProgress(ctx,'obs_recall',{handle:row.id},result,'done','first');const revision=progress.revision();
 assert.ok(revision>0);
 const duplicate=s.record(content);
 for(let n=0;n<8;n++){
  const alias=[row.id,result.handle,duplicate.id][n%3],again=recall(alias,1,s.chat.id);
  observeProgress(ctx,'obs_recall',{handle:alias},again,'done',`repeat-${n}`);progress.correctionDelivered();
 }
 assert.equal(progress.revision(),revision,'Different receipt IDs for identical source are not new evidence');
 assert.equal(progress.shouldStop(),true,'Existing bounded stagnation protection still applies');
});

test('compacted recall points directly to the original source page, never an archive of that recall page',async()=>{
 const s=setup(),original=JSON.stringify({path:'source.txt',content:'Exact source with quotes " and Žluťoučký 🛰️\n'.repeat(600)});
 const source=s.record(original),first=recall(source.id,2,s.chat.id);
 const content=JSON.stringify(first),wrapper='msg_recalled_page';
 addObservation({handle:wrapper,conversation_id:s.chat.id,tool:'obs_recall',content,bytes:Buffer.byteLength(content),first_request:4});
 assert.equal(project(content,wrapper,'stored'),content,'A new page is delivered intact before packing');
 const packed=JSON.parse(project(content,wrapper,'pack'));
 assert.deepEqual(packed.recall,{tool:'obs_recall',arguments:{handle:first.handle,page:2}});
 assert.equal(packed.contentOmitted,true);assert.equal(packed.historical,true);
 assert.ok(!JSON.stringify(packed).includes(wrapper),'No recursive wrapper address is advertised');
 const recovered=await executeTool(packed.recall.tool,packed.recall.arguments,{conversationId:s.chat.id,workspace:s.temp.path});
 assert.equal(recovered.result.text,first.text);assert.equal(recovered.result.tool,'read_file');
 assert.equal(recall(wrapper,1,s.chat.id).text,Buffer.from(content).subarray(0,4096).toString('utf8'),'Projection does not replace saved original bytes');
 assert.equal(recall(first.handle,2,s.other.id),null);
});

test('history pages retain their query and original pagination through compaction',async()=>{
 const s=setup(),source=s.record(JSON.stringify({content:'Evidence Ž 原始\n'.repeat(1100)}));
 const context={conversationId:s.chat.id,workspace:s.temp.path};
 const page=(await executeTool('history_recall',{query:source.id,page:2},context)).result;
 assert.equal(page.query,source.id);assert.equal(page.page,2);assert.ok(page.pages>2);
 const content=JSON.stringify(page),wrapper='msg_history_page';
 addObservation({handle:wrapper,conversation_id:s.chat.id,tool:'history_recall',content,bytes:Buffer.byteLength(content),first_request:5});
 const packed=JSON.parse(project(content,wrapper,'pack'));
 assert.deepEqual(packed.recall,{tool:'history_recall',arguments:{query:source.id,page:2}});
 assert.equal(packed.pages,page.pages);
 const recovered=(await executeTool(packed.recall.tool,packed.recall.arguments,context)).result;
 assert.equal(recovered.text,page.text);assert.equal(recovered.pages,page.pages);
 assert.equal(project(content,wrapper,'full'),content,'Exact full history stays available');
});
