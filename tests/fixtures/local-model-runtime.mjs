// An isolated UI fixture: replace only the configured mock llama executable.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

if (process.env.SPARK_TEST_LLAMA_SERVER === "1") {
  const value = flag => process.argv[process.argv.indexOf(flag) + 1];
  createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: value("--alias") }] }));
    } else if (request.method === "GET" && request.url === "/props") {
      // What llama-server reports for the window it was started with: n_ctx per slot, 4 slots sharing it.
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ default_generation_settings: { n_ctx: Number(value("--ctx-size")) }, total_slots: 4, model_alias: value("--alias") }));
    } else { response.writeHead(404); response.end("No inference in this fixture."); }
  }).listen(Number(value("--port")), "127.0.0.1");
} else {
  const spawn = childProcess.spawn, execFile = childProcess.execFile;
  childProcess.spawn = (command, args, options) => {
    if (command === process.execPath && args?.includes("--model")) {
      return spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
        ...options, env: { ...process.env, SPARK_TEST_LLAMA_SERVER: "1" },
      });
    }
    return spawn(command, args, options);
  };
  // The mock llama-server's --help: b10360's lines for the prompt-checkpoint flags the app checks before passing them.
  childProcess.execFile = (command, args, ...rest) => {
    if (command === process.execPath && args?.[0] === "--help") {
      rest.at(-1)(null, "-cms,  --checkpoint-min-step N          minimum spacing between context checkpoints in tokens (default: 8192)\n"
        + "-ctxcp, --ctx-checkpoints, --swa-checkpoints N\n    max number of context checkpoints to create per slot (default:\n    32)\n", "");
      return;
    }
    return execFile(command, args, ...rest);
  };
  syncBuiltinESMExports();
}
