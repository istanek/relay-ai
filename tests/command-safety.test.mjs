import test from "node:test";
import assert from "node:assert/strict";
import { destructiveCommand } from "../lib/commandSafety.ts";

test("ordinary build, test and in-workspace cleanup commands need no approval in Auto mode", () => {
  for (const command of [
    "npm test", "node scripts/check.mjs", "npm run build && npm run typecheck", "python -m pytest -k kill",
    "rd /s /q dist", "rmdir /s /q .next", "Remove-Item -Recurse -Force node_modules", "Remove-Item .\\out -Recurse", "rm -rf ./build dist", "rm -rf node_modules", "del /q *.tmp",
    "git status", "git push origin fix/x", "git clean -n", "git reset --soft HEAD~1", "git checkout -- src/file.ts",
    "Get-Process chrome", "echo shutdown hook installed", "npm run kill-port", "Copy-Item images\\car.png site\\car.png -Force",
  ]) assert.equal(destructiveCommand(command), null, command);
});

test("process termination, power, disk, registry and forced git actions are flagged with a reason", () => {
  const observed = "$browser = (Get-Command agent-browser -ErrorAction SilentlyContinue).Source; & $browser --session x close 2>$null; Get-Process -Name 'agent-browser*','chrome' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -notlike '*Program Files*' } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2";
  const risk = destructiveCommand(observed);
  assert.equal(risk?.kind, "process-termination"); assert.match(risk.match, /^Stop-Process/); assert.match(risk.reason, /processes/);
  const cases = {
    "taskkill /IM chrome.exe /F": "process-termination", "pkill -f node": "process-termination", "kill -9 4242": "process-termination", "kill $pid": "process-termination",
    "Stop-Computer -Force": "system-power", "shutdown /r /t 0": "system-power", "sudo reboot": "system-power",
    "Format-Volume -DriveLetter D": "disk-or-registry", "reg delete HKCU\\Software\\X /f": "disk-or-registry", "Remove-Item -Recurse HKLM:\\Software\\X": "disk-or-registry", "dd if=/dev/zero of=/dev/sda": "disk-or-registry",
    "git push --force origin main": "history-destroying-git", "git push -f": "history-destroying-git", "git reset --hard HEAD~3": "history-destroying-git", "git clean -fdx": "history-destroying-git",
  };
  for (const [command, kind] of Object.entries(cases)) assert.equal(destructiveCommand(command)?.kind, kind, command);
});

test("recursive deletion is flagged only when it reaches outside the working folder", () => {
  for (const command of ["Remove-Item -Recurse -Force \"$env:LOCALAPPDATA\\hermes\"", "rm -rf ~/projects", "rm -rf /tmp/spark", "rmdir /s /q C:\\Users\\me\\Desktop\\old", "rm -rf ../sibling", "rimraf C:\\temp", "Remove-Item C:\\Users\\me\\x -Recurse"]) {
    assert.equal(destructiveCommand(command)?.kind, "deletion-outside-workspace", command);
  }
  for (const command of ["rm -rf build", "Remove-Item .\\out -Recurse", "rd /s /q .next", "rm -r ./cache/*"]) assert.equal(destructiveCommand(command), null, command);
});
