// Opt-in live check: official native runtime in an isolated test agent folder.
// Run with --experimental-strip-types --import ./tests/register.mjs.
import { join } from "node:path";
import { tempWorkspace } from "../tests/helpers.mjs";
import { closeDb } from "../lib/storage/db.ts";
import { ensureLlamaRuntime, nativeRuntimeStatus, assertNativePE, nativeArchitecture } from "../lib/models/nativeRuntime.ts";
const temp = tempWorkspace();
process.env.SPARK_CHAT_DB = join(temp.path,"test.db");
process.env.SPARK_AGENT_HOME = join(temp.path,"agent");
process.env.LLAMA_SERVER_EXE = join(temp.path,"missing-llama-server.exe");
let last = "";
const timer = setInterval(() => { const {install} = nativeRuntimeStatus(); const label = `${install.phase}: ${install.message} (${Math.round(install.downloaded / 1048576)} MiB)`; if(label !== last) { console.log(label); last=label; } },5000);
try {
  const exe = await ensureLlamaRuntime(); assertNativePE(exe,nativeArchitecture());
  console.log(JSON.stringify({verified:true,host:nativeArchitecture(),...nativeRuntimeStatus().install}));
} finally { clearInterval(timer); closeDb(); temp.cleanup(); }
