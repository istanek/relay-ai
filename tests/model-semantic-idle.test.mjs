import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { streamTurn } from '../lib/models/provider.ts';
import { InterruptedModelStreamError } from '../lib/models/interruptedStream.ts';
import { fakeProvider } from './helpers.mjs';

const cleanup=[];
afterEach(async()=>{ for(const close of cleanup.splice(0).reverse()) await close(); });
const config=(url,protocol='openai')=>({endpoint:{id:'idle-probe',label:'Local transport probe',baseUrl:url,type:protocol,apiKey:'fixture'},model:'fixture',maxTokens:512,temperature:0,enableThinking:false,...(protocol==='ollama'?{ollamaContext:8192}:{})});
const stream=(cfg,options={})=>streamTurn([{role:'user',content:'Transport probe'}],cfg,{onDelta(){},onThinking(){},semanticIdleMs:180,...options});

for(const protocol of ['openai','ollama','anthropic']) test(`${protocol}: real heartbeat-only HTTP stream times out without executable partial actions`,async()=>{
  let closed=false, heartbeats=0;
  const provider=await fakeProvider((_body,response)=>{
    response.writeHead(200,{'content-type':protocol==='ollama'?'application/x-ndjson':'text/event-stream'});
    const send=value=>response.write(protocol==='ollama'?JSON.stringify(value)+'\n':'data: '+JSON.stringify(value)+'\n\n');
    if(protocol==='openai') send({choices:[{delta:{tool_calls:[{index:0,id:'partial',function:{name:'write_file',arguments:'{"path":"never.txt"'}}]}}]});
    if(protocol==='ollama') send({message:{tool_calls:[{function:{name:'write_file',arguments:{path:'never.txt'}}}]},done:false});
    if(protocol==='anthropic') {
      send({type:'message_start',message:{model:'fixture'}});
      send({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'partial',name:'write_file',input:{}}});
      send({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"path":"never.txt"'}});
    }
    const timer=setInterval(()=>{heartbeats++;if(protocol==='ollama')send({message:{},done:false});else response.write(': heartbeat\n\n');},20);
    response.on('close',()=>{clearInterval(timer);closed=true;});
  }); cleanup.push(()=>provider.close());
  const started=Date.now();
  // A busy machine can hold the heartbeats back for a few hundred milliseconds, so the idle limit leaves room for them.
  await assert.rejects(stream(config(provider.url,protocol),{semanticIdleMs:1000}),error=>{
    assert.ok(error instanceof InterruptedModelStreamError);assert.equal(error.causeKind,'idle');assert.deepEqual(error.result.toolCalls,[]);return true;
  });
  await delay(30);
  assert.ok(heartbeats>1);assert.equal(closed,true);assert.ok(Date.now()-started<2000,'The connection was cancelled despite continuing bytes');
});

test('actual reasoning, content and changed arguments renew transport time; duplicate argument callbacks do not',async()=>{
  const provider=await fakeProvider(async(_body,response)=>{
    response.writeHead(200,{'content-type':'text/event-stream'});
    const send=delta=>response.write('data: '+JSON.stringify({choices:[{delta}]})+'\n\n');
    send({reasoning_content:'checking '});await delay(75);
    send({reasoning_content:'evidence '});await delay(75);
    send({content:'Result '});await delay(75);
    send({tool_calls:[{index:0,id:'safe',function:{name:'read_file',arguments:'{"path":'}}]});await delay(75);
    send({tool_calls:[{index:0,function:{arguments:'"notes.txt"}'}}]});await delay(75);
    response.end('data: '+JSON.stringify({choices:[{delta:{},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n');
  });cleanup.push(()=>provider.close());
  const result=await stream(config(provider.url));
  assert.equal(result.content,'Result ');assert.equal(result.reasoning,'checking evidence ');assert.equal(result.toolCalls.length,1);
  // A connection which only repeats the same argument/name is a semantic stall.
  const stuck=await fakeProvider((_body,response)=>{
    response.writeHead(200,{'content-type':'text/event-stream'});
    const timer=setInterval(()=>response.write('data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'same',function:{name:'read_file',arguments:''}}]}}]})+'\n\n'),20);
    response.on('close',()=>clearInterval(timer));
  });cleanup.push(()=>stuck.close());
  await assert.rejects(stream(config(stuck.url)),error=>error instanceof InterruptedModelStreamError&&error.causeKind==='idle');
});

test('Stop remains Stop and a server that never sends headers is bounded too',async()=>{
  const provider=await fakeProvider((_body,response)=>{response.on('close',()=>{});});cleanup.push(()=>provider.close());
  const controller=new AbortController(), stop=new DOMException('Stopped by the user.','AbortError');
  const pending=stream(config(provider.url),{signal:controller.signal});
  setTimeout(()=>controller.abort(stop),40);
  await assert.rejects(pending,error=>error===stop);
  await assert.rejects(stream(config(provider.url)),error=>error instanceof InterruptedModelStreamError&&error.causeKind==='idle');
});
