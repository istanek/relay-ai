import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
const files = readdirSync(new URL("../tests/", import.meta.url)).filter(file => file.endsWith(".test.mjs")).map(file => `tests/${file}`);
const child = spawn(process.execPath, ["--experimental-strip-types", "--import", "./tests/register.mjs", "--test", "--test-concurrency=1", ...files], { stdio: "inherit", windowsHide: true });
child.on("exit", code => process.exit(code ?? 1));
