// The window over a Next dev server, so the shell can be worked on with hot
// reload still running. Start `npm run dev` first.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const electron = require("electron");

const url = process.env.SPARK_CHAT_DEV_URL ?? "http://127.0.0.1:3210";

const child = spawn(electron, ["."], {
  stdio: "inherit",
  env: { ...process.env, SPARK_CHAT_DEV_URL: url },
});

child.on("exit", (code) => process.exit(code ?? 0));
