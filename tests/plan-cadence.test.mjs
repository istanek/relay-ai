import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider, reply } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, getAgentState, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";

test("the owner sees a checkpoint after the fifth successful batch and a real partial plan before answering", async t => {
  const temp=tempWorkspace(),old={...process.env};
  for(let n=2;n<=6;n++) writeFileSync(join(temp.path,n+".txt"),"Record "+n);
  const plan=done=>({name:"update_plan",args:{steps:[
    {step:"Read supplied files",status:done?"completed":"in_progress"},
    {step:"Report the result",status:done?"in_progress":"pending"}
  ]}});
  const turns=[];
  const provider=await fakeProvider((body,response)=>{
    turns.push(body);
    const n=turns.length;
    if(n===1 || n===7)return reply(response,{calls:[plan(n===7)]});
    if(n<=6)return reply(response,{calls:[{name:"read_file",args:{path:n+".txt"}}]});
    return reply(response,{content:"The five records are numbered 2 to 6."});
  });
  t.after(async()=>{
    await provider.close();closeDb();temp.cleanup();
    for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];
    Object.assign(process.env,old);
  });
  useProvider(provider.url,{AGENT_WORKSPACE:temp.path,SPARK_AGENT_HOME:join(temp.path,"agent"),SPARK_MCP_SERVERS:"",
    SPARK_TASK_MAX_ROUNDS:"16",LLM_MAX_ROUNDS:"16",LLM_CONTEXT_TOKENS:"65536"});
  const conv=createConversation("Plan checkpoint"),entry=beginRun(conv.id,temp.path,"test","test-model");
  addMessage(conv.id,"user","Read 2.txt through 6.txt and tell me their numbers. Track your progress.",{runId:entry.run.id});
  await executeRun(entry);
  assert.ok(turns.length>=8);
  assert.doesNotMatch(JSON.stringify(turns[5].messages),/Progress checkpoint/);
  assert.match(JSON.stringify(turns[6].messages),/Progress checkpoint/);
  assert.deepEqual(listMessages(conv.id).filter(r=>r.name==="update_plan").map(r=>r.detail),["0/2 completed","1/2 completed"]);
  assert.deepEqual(getAgentState(conv.id).plan.map(x=>x.status),["completed","in_progress"]);
});

test("writing only working notes preserves the current task's partially completed checklist", async t => {
  const temp=tempWorkspace(),old={...process.env};
  const steps=[{step:"Inspect reference",status:"completed"},{step:"Measure",status:"in_progress"}];
  const calls=[{steps},{steps:[],notes:"Mesh checked. Measure the span next."}];
  const provider=await fakeProvider((_body,response)=>{
    const args=calls.shift();
    return reply(response,args?{calls:[{name:"update_plan",args}]}:{content:"The reference is inspected. Measurement is pending."});
  });
  t.after(async()=>{
    await provider.close();closeDb();temp.cleanup();
    for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];
    Object.assign(process.env,old);
  });
  useProvider(provider.url,{AGENT_WORKSPACE:temp.path,SPARK_AGENT_HOME:join(temp.path,"agent"),SPARK_MCP_SERVERS:""});
  const conv=createConversation("Journal"),entry=beginRun(conv.id,temp.path,"test","test-model");
  addMessage(conv.id,"user","Record the two steps and add a working note.",{runId:entry.run.id});
  await executeRun(entry);
  const records=listMessages(conv.id).filter(r=>r.name==="update_plan");
  assert.deepEqual(records.map(r=>r.detail),["1/2 completed","1/2 completed"]);
  assert.equal(JSON.parse(records[1].content).notes,"Mesh checked. Measure the span next.");
  assert.deepEqual(getAgentState(conv.id).plan,steps);
});
