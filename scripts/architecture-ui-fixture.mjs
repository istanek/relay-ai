// Test driver only. Synthetic task identity; all operations, verification and
// receipts below come from production code, real processes and real SQLite.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [stage, workspace, output, node] = process.argv.slice(2);
const load = file => import(pathToFileURL(join(stage, 'lib', file + '.ts')).href);
// 2026-11-13: lib/ is one folder per area since the moves of 2026-11-12 (465ba2e storage, 41918cf tools, c8fabbd
// integrations, 8a5cf2a agent). The flat names stopped the fixture with ERR_MODULE_NOT_FOUND for lib/db.ts before
// it did anything. The same modules and exports, at their folders.
const database = await load('storage/db'), { beginRun } = await load('agent/runs'), { executeTool } = await load('tools/tools');
const { buildReceipt } = await load('storage/receipts'), { releaseWorkspaceWriter } = await load('tools/toolOperations');
const { disconnectMcp } = await load('integrations/mcpServers');
database.setSetting('development.node', node);
const html = label => `<!doctype html><html><head><meta charset="utf-8"><title>${label}</title></head><body><h1>${label}</h1><button id="count">Count</button><output id="value">0</output><script>document.querySelector('#count').onclick=()=>document.querySelector('#value').textContent=String(Number(document.querySelector('#value').textContent)+1);</script></body></html>`;
const mcpFile = join(output, 'actual-mcp-server.mjs');
writeFileSync(mcpFile, `import { McpServer } from ${JSON.stringify(pathToFileURL(join(stage, 'node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js')).href)};
import { StdioServerTransport } from ${JSON.stringify(pathToFileURL(join(stage, 'node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js')).href)};
import { writeFileSync } from 'node:fs';
const server = new McpServer({ name:'actual-local-artifact-check', version:'1' });
server.registerTool('create_page',{ description:'Write the dedicated test HTML file', inputSchema:{} },async()=>{writeFileSync(process.argv[2],${JSON.stringify(html('MCP verified page'))});return {content:[{type:'text',text:'Dedicated HTML file written'}]};});
await server.connect(new StdioServerTransport());
`);
process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ id:'artifact-check',name:'Actual dedicated local MCP',enabled:true,transport:'stdio',command:node,args:[mcpFile,join(workspace,'mcp.html')],env:{} }])).toString('base64');
const evidence = [];
try {
  for (const producer of ['run_command', 'mcp_call']) {
    const path = producer === 'run_command' ? 'shell.html' : 'mcp.html';
    const conversation = database.createConversation(`Actual ${producer} website`, 'spark');
    const entry = beginRun(conversation.id,workspace,'unconfigured','no-inference');
    const context = { conversationId:conversation.id,runId:entry.run.id,workspace,signal:entry.controller.signal };
    try {
      database.addMessage(conversation.id,'user',`Create and verify the dedicated ${path} test page.`,{runId:entry.run.id});
      const args = producer === 'run_command' ? { command:process.platform === 'win32'
        ? `Set-Content -LiteralPath 'shell.html' -Value '${html('Shell verified page').replaceAll("'","''")}' -Encoding UTF8`
        : `printf '%s' '${html('Shell verified page').replaceAll("'", "'\"'\"'")}' > shell.html`,outputs:[path] }
        : {server:'artifact-check',tool:'create_page',arguments:'{}',outputs:[path]};
      const call = `actual-${producer}`;
      database.addMessage(conversation.id,'assistant','',{runId:entry.run.id,toolCalls:JSON.stringify([{id:call,type:'function',function:{name:producer,arguments:JSON.stringify(args)}}])});
      const outcome = await executeTool(producer,args,context);
      database.addMessage(conversation.id,'tool',JSON.stringify(outcome.result),{runId:entry.run.id,name:producer,state:'done',toolCallId:call});
      const verification = (await executeTool('verify_task',{},context)).result;
      assert.equal(verification.passed,true,JSON.stringify(verification.results));
      // This attribution is explicit: no assistant/model response is invented.
      database.addMessage(conversation.id,'assistant',`Local test driver completed actual ${producer} execution and production verification. No model was called.`,{runId:entry.run.id});
      database.finishRun(entry.run.id,'completed');
      const receipt = buildReceipt(entry.run.id); database.saveReceipt(entry.run.id,receipt);
      assert.ok(receipt.artifacts.some(item=>item.path===path && item.producer===producer));
      evidence.push({conversationId:conversation.id,runId:entry.run.id,path,producer,receipt});
    } finally { releaseWorkspaceWriter(entry.run.id); entry.dispose(); }
  }
  writeFileSync(join(output,'actual-tool-evidence.json'),JSON.stringify(evidence,null,2));
  console.log('PASS: actual shell + stdio MCP HTML writes, production verification and durable receipts');
} finally { await disconnectMcp(); database.closeDb(); }
