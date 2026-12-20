import test from "node:test";
import assert from "node:assert/strict";
import { destructiveCommand, hostPersistenceRisk } from "../lib/security/commandSafety.ts";

test("ordinary build, test and in-workspace cleanup commands need no approval in Auto mode", () => {
  for (const command of [
    "npm test", "node scripts/check.mjs", "npm run build && npm run typecheck", "python -m pytest -k kill",
    "rd /s /q dist", "rmdir /s /q .next", "Remove-Item -Recurse -Force node_modules", "Remove-Item .\\out -Recurse", "rm -rf ./build dist", "rm -rf node_modules", "del /q *.tmp", "rm -r ./cache/*",
    "rm -rf ./build > /dev/null", "rm -rf dist 2>$null", "Get-ChildItem .\\dist -Recurse | Remove-Item -Recurse -Force", "git ls-files --others | xargs rm -r",
    "git status", "git push origin fix/x", "git clean -n", "git reset --soft HEAD~1", "git checkout -- src/file.ts", "git commit -m \"fix reboot handling and halt on error\"",
    "Get-Process chrome", "echo shutdown hook installed", "npm run kill-port", "npm run halt", "Copy-Item images\\car.png site\\car.png -Force",
    // Risk words as arguments of read-only programs are not commands.
    "grep -rn pkill scripts", "rg Stop-Process -g *.ps1", "Select-String reboot log.txt", "echo \"taskkill\"", "node scripts/killall-servers.mjs", "dotnet format C:\\proj\\x.csproj", "Write-Output kill",
    // Flags that merely contain the letters of a verb.
    "docker run --rm -v C:\\repo:/app python:3 pip install -r requirements.txt",
    // A single file outside the workspace is not a recursive deletion.
    "Remove-Item -Force C:\\x\\file.tmp",
  ]) assert.equal(destructiveCommand(command), null, command);
});

test("process termination, power, disk, registry and forced git actions are flagged with a reason", () => {
  const observed = "$browser = (Get-Command agent-browser -ErrorAction SilentlyContinue).Source; & $browser --session x close 2>$null; Get-Process -Name 'agent-browser*','chrome' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -notlike '*Program Files*' } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2";
  const risk = destructiveCommand(observed);
  assert.equal(risk?.kind, "process-termination"); assert.match(risk.match, /Stop-Process/); assert.match(risk.reason, /processes/);
  const cases = {
    "taskkill /IM chrome.exe /F": "process-termination", "pkill -f node": "process-termination", "kill -9 4242": "process-termination", "kill $pid": "process-termination",
    "kill -Name chrome": "process-termination", "spps -Name chrome -Force": "process-termination", "Get-Process chrome | kill": "process-termination", "(Get-Process notepad).Kill()": "process-termination",
    "kill $(lsof -ti:3000)": "process-termination", "lsof -ti:3000 | xargs kill -9": "process-termination", "fuser -k 3000/tcp": "process-termination",
    "wmic process where name='chrome.exe' call terminate": "process-termination", "Get-CimInstance Win32_Process -Filter \"name='chrome.exe'\" | Invoke-CimMethod -MethodName Terminate": "process-termination",
    "sudo kill -9 1234": "process-termination",
    "Stop-Computer -Force": "system-power", "shutdown /r /t 0": "system-power", "shutdown now": "system-power", "sudo reboot": "system-power", "systemctl poweroff": "system-power",
    "Format-Volume -DriveLetter D": "disk-or-registry", "format D: /q": "disk-or-registry", "reg delete HKCU\\Software\\X /f": "disk-or-registry", "reg add HKLM\\SYSTEM\\X /v LongPathsEnabled /t REG_DWORD /d 1": "disk-or-registry",
    "Set-ItemProperty HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem -Name LongPathsEnabled -Value 1": "disk-or-registry", "Remove-Item -Recurse HKLM:\\Software\\X": "disk-or-registry", "dd if=/dev/zero of=/dev/sda": "disk-or-registry",
    "git push --force origin main": "history-destroying-git", "git push -f": "history-destroying-git", "git push origin +main": "history-destroying-git", "git reset --hard HEAD~3": "history-destroying-git", "git clean -fdx": "history-destroying-git", "git clean --force -d": "history-destroying-git",
  };
  for (const [command, kind] of Object.entries(cases)) assert.equal(destructiveCommand(command)?.kind, kind, command);
});

test("recursive deletion is flagged only when the whole command reaches outside the working folder", () => {
  for (const command of [
    "Remove-Item -Recurse -Force \"$env:LOCALAPPDATA\\hermes\"", "rm -rf ~/projects", "rm -rf /tmp/spark", "rm -rf /c/Users/me/x", "rmdir /s /q C:\\Users\\me\\Desktop\\old", "rm -rf ../sibling", "rimraf C:\\temp", "Remove-Item C:\\Users\\me\\x -Recurse", "rm --recursive --force /var/tmp/x",
    // The path sits in another stage or statement.
    "Get-ChildItem C:\\Users\\me\\x | Remove-Item -Recurse -Force", "Get-ChildItem $env:TEMP -Recurse | Remove-Item -Force -Recurse", "find ~/old -type f | xargs rm -rf",
    "cd C:\\Users\\me\\x; rm -rf .", "cd ~/old && rm -rf *", "Set-Location $env:USERPROFILE\\Desktop; Remove-Item -Recurse -Force old", "$p = \"C:\\Users\\me\\x\"; Remove-Item $p -Recurse",
    "Remove-Item `\n  -Recurse -Force `\n  C:\\Users\\me\\x",
  ]) assert.equal(destructiveCommand(command)?.kind, "deletion-outside-workspace", command);
  for (const command of ["rm -rf build", "Remove-Item .\\out -Recurse", "rd /s /q .next", "rm -r ./cache/*", "cd dist && rm -rf *"]) assert.equal(destructiveCommand(command), null, command);
});

// Found while measuring a Terminal-Bench finding on absolute paths (2026-12-20): a step up was seen only at the start of a
// word and only before a separator, a space or the end. `rm -rf x/../../etc`, `rm -rf ./..`, `rm -rf ".."` and
// `rm -rf ..;echo done` ran in Auto mode without a card. Owner's decision of that day: asked "Mám zavřít i starší
// mezeru s „..“ uprostřed relativní cesty v commandSafety?", the owner answered "Ano, zavřít".
test("a step up counts as a whole segment of a path, wherever the segment stands", () => {
  const steps = [
    // As before: at the start of a word.
    "rm -rf ../sibling", "rm -rf ..", "cd .. && rm -rf x",
    // In the middle or at the end of a path, with either separator.
    "rm -rf x/../../etc", "rm -rf build/../../sibling", "rm -rf ./..", "rm -rf ./../x", "rm -rf dist/..", "rm -rf a/../b", "rm -rf x/..\\..\\y",
    "Remove-Item -Recurse .\\a\\..\\..\\x", "rd /s /q a\\..\\..\\b", "cd build/../.. && rm -rf x", "Remove-Item -Recurse \"$dir\\..\\x\"",
    // Before a quote, a statement separator, a closing bracket or a comma.
    "rm -rf \"..\"", "rm -rf '..'", "rm -rf \"x/..\"", "rm -rf ..;echo done", "rm -rf x/..; echo done", "(cd x && rm -rf ..)", "Remove-Item -Recurse build,..\\other",
    // The other members of the two classes: after `=`, before a closing brace, `&`, `|` and a backtick.
    "d=..; rm -rf $d/x", "rm -rf {x,..}", "cd ..&&rm -rf x", "echo ..|xargs rm -rf", "rm -rf `echo ..`",
    // In another statement than the deletion, with `;` after the step: it ran before, and written with `&&` it asked.
    "rm -rf build; mkdir build; cd build; cmake ..; make", "cd web; Remove-Item -Recurse -Force node_modules; npm install; cd ..; npm test",
  ];
  for (const command of steps) for (const workspace of ["", "/app", "C:\\work\\proj"]) {
    assert.equal(destructiveCommand(command, workspace)?.kind, "deletion-outside-workspace", `${command} in ${workspace || "no working folder"}`);
  }
  // Two dots that are no step up: an ellipsis, a range, a name that starts or ends with dots, a spread.
  for (const command of ["rm -rf build; echo Cleaning...", "rm -rf build; echo \"...\"", "1..40 | ForEach-Object { Remove-Item -Recurse \"d$_\" }",
    "git log main..feature; rm -rf dist", "git diff HEAD~3..HEAD > p.diff; rm -rf dist", "rm -rf dist ..build", "rm -rf a..b", "rm -rf .../x", "rm -rf x/..hidden",
    "rm -rf x/...", "rm -rf build; node -e \"console.log([...'ab'])\"", "rm -rf build; node -e \"f(...args)\""]) {
    assert.equal(destructiveCommand(command), null, command);
    assert.equal(destructiveCommand(command, "/app"), null, command);
  }
});

// Measured on 2026-12-20, after the step up above: a target outside the working folder counted only after a space, a
// quote, `=` or an opening bracket. Right after a comma it did not, and PowerShell, which runs the commands on
// Windows, reads a comma as a list: `Remove-Item -Recurse -Force dist,C:\Users\me\Documents` deleted both without
// a card. The same held inside braces (`rm -rf {dist,/etc}`), after cmd's `;` and after a parameter's colon
// (`-Path:C:\x`). Owner's decision of that day, after asking how serious it is: asked "Mám tu mezeru zavřít?",
// the owner answered "Ano, zavřít".
test("an outside target counts right after a list or statement separator, an opening brace and a parameter's colon", () => {
  const outside = [
    // A list: PowerShell's comma, the shell's braces, cmd's comma and semicolon.
    "Remove-Item -Recurse -Force dist,C:\\Users\\me\\Documents", "Remove-Item -Recurse dist,$env:USERPROFILE\\Documents", "Remove-Item -Recurse dist,~\\Documents",
    "Remove-Item -Recurse dist,\\\\server\\share\\x", "Remove-Item -Recurse dist,%TEMP%\\x", "Remove-Item -Recurse dist,..\\other",
    "rm -rf {dist,/etc}", "rm -rf {/etc,dist}", "rm -rf {~/old,dist}", "rm -rf {..,dist}",
    "cmd /c \"rd /s /q dist;C:\\Users\\me\\x\"", "cmd /c \"rd /s /q dist,C:\\Users\\me\\x\"", "rd /s /q dist;C:\\Users\\me\\x",
    // The end of a statement without a space after it.
    "rm -rf dist;rm -rf x;/etc/init.d/x stop", "rm -rf dist|/etc", "rm -rf dist&/etc",
    // PowerShell's -Name:value.
    "Remove-Item -Recurse -Path:C:\\Users\\me\\x", "Remove-Item -Recurse -Path:~\\x", "Remove-Item -Recurse -LiteralPath:\"C:\\Users\\me\\x\"", "Remove-Item -Recurse -Path:..\\x",
  ];
  for (const command of outside) for (const workspace of ["", "/app", "C:\\work\\proj"]) {
    assert.equal(destructiveCommand(command, workspace)?.kind, "deletion-outside-workspace", `${command} in ${workspace || "no working folder"}`);
  }
  // The same separators before something that is no outside target: a list of places in the folder, text, an address.
  for (const command of ["Remove-Item -Recurse a,b,c", "rm -rf {build,dist}", "Remove-Item -Recurse -Path:dist", "rm -rf build; echo a,b;c|d",
    "rm -rf build; sed -i 's,old,new,' f.txt", "rm -rf build; git log --format=%h,%s", "rm -rf build; echo '{\"a\":1}'", "rm -rf build;npm run build", "rm -rf build|cat",
    "Get-ChildItem dist -Recurse | Remove-Item -Recurse -Force; Write-Output done;exit 0", "rm -rf \"${BUILD_DIR}/tmp\"",
    "rm -rf node_modules && npm install --registry https://registry.npmjs.org", "rm -rf dist; curl -s http://localhost:3000/health"]) {
    assert.equal(destructiveCommand(command), null, command);
    assert.equal(destructiveCommand(command, "/app"), null, command);
  }
  // What it costs: a rooted word after a comma in other text of a command that also deletes recursively asks.
  assert.equal(destructiveCommand("rm -rf build; sed -i 's,/usr,/opt,' f.txt")?.kind, "deletion-outside-workspace");
});

// Measured with the starts above (2026-12-20): PowerShell's `$env:TEMP` counted as a place outside the working folder,
// its other spelling `${env:TEMP}` did not. Owner's decision of that day: asked "Mám doplnit i zápis proměnné
// prostředí ${env:TEMP}?", the owner answered "Ano, doplnit".
test("an environment place counts in braces as it does without them", () => {
  for (const command of ["Remove-Item -Recurse $env:TEMP\\x", "Remove-Item -Recurse ${env:TEMP}\\x", "Remove-Item -Recurse ${Env:USERPROFILE}\\Documents",
    "Remove-Item -Recurse \"${env:LOCALAPPDATA}\\x\"", "Remove-Item -Recurse dist,${env:TEMP}\\x", "Remove-Item -Recurse -Path:${env:TEMP}\\x",
    "$d = ${env:TEMP}; Remove-Item -Recurse $d\\x", "rm -rf ${HOME}/old", "rm -rf $HOME/old"]) {
    for (const workspace of ["", "C:\\work\\proj"]) assert.equal(destructiveCommand(command, workspace)?.kind, "deletion-outside-workspace", command);
  }
  // Another variable in braces is not an environment place: what it holds is not in the text, as before.
  for (const command of ["rm -rf \"${BUILD_DIR}/tmp\"", "Remove-Item -Recurse ${name}", "Remove-Item -Recurse ${environment}\\x"]) {
    assert.equal(destructiveCommand(command, "C:\\work\\proj"), null, command);
  }
});

test("OS scheduled tasks and services require individual approval without blocking queries or ordinary servers", () => {
  for (const command of [
    "Register-ScheduledTask -TaskName stavspis-dev-server -Action $action -Force; Start-ScheduledTask -TaskName stavspis-dev-server",
    "ScheduledTasks\\Register-ScheduledTask -TaskName demo -Action $a", "& 'C:\\Windows\\System32\\schtasks.exe' /Create /TN demo /TR node",
    "schtasks.exe /Run /TN demo", "schtasks /Change /TN demo /Enable", "schtasks /Delete /TN demo /F", "Start-ScheduledTask -TaskName demo",
    "Set-ScheduledTask -TaskName demo", "Enable-ScheduledTask -TaskName demo", "Unregister-ScheduledTask -TaskName demo", "Stop-ScheduledTask -TaskName demo",
    "New-Service -Name demo -BinaryPathName node", "Set-Service -Name demo -StartupType Automatic", "Restart-Service demo", "sc.exe create demo binPath= node",
    "sc.exe config demo start= auto", "sc.exe start demo", "sc.exe delete demo", "sudo systemctl --user enable --now demo.service",
    "systemctl start demo", "systemctl daemon-reload", "service demo restart", "launchctl bootstrap gui/501 demo.plist", "launchctl kickstart gui/501/demo",
    "launchctl unload demo.plist", "crontab jobs.txt", "crontab -e", "crontab -r", "cat jobs.txt | crontab -", "crontab -u user jobs.txt",
    "powershell -NoProfile -Command 'Start-ScheduledTask -TaskName demo'", "cmd /c \"schtasks /Run /TN demo\"",
    "if ($true) { Register-ScheduledTask -TaskName demo }", "Regis`ter-ScheduledTask -TaskName demo",
    "Set-Location 'C:\\'; Register-ScheduledTask -TaskName demo", "Write-Output 'C:\\'; Start-ScheduledTask -TaskName demo",
  ]) assert.equal(destructiveCommand(command)?.kind, "host-persistence", command);
  for (const command of [
    "npm run dev", "node server.mjs", "npm test", "Get-ScheduledTask", "Get-ScheduledTaskInfo -TaskName demo", "schtasks /Query /TN demo",
    "New-ScheduledTaskAction -Execute node", "New-ScheduledTaskTrigger -AtLogOn", "New-ScheduledTask -Action $a -Trigger $t",
    "Get-Service", "sc.exe query demo", "systemctl --user status demo", "systemctl show demo", "systemctl list-units", "systemctl is-active demo",
    "launchctl list", "launchctl print gui/501/demo", "crontab -l", "crontab -u user -l", "rg Register-ScheduledTask .",
    "Write-Output 'Register-ScheduledTask example'", "Write-Output 'example; Start-ScheduledTask -TaskName demo'",
    "rg 'foo; schtasks /Run | Register-ScheduledTask' .", "git commit -m 'document; systemctl start example'",
    "# Register-ScheduledTask -TaskName example", "echo \"foo | Register-ScheduledTask\"",
  ]) assert.equal(hostPersistenceRisk(command), null, command);
});

test("runnable script strings are checked without treating process cleanup or reports as host registration", () => {
  for (const text of [
    "const cp = require('node:child_process'); cp.execSync('schtasks /Create /TN demo /TR node');",
    JSON.stringify({ scripts: { setup: "systemctl --user enable demo" } }),
    "#!/bin/sh\ncrontab ./jobs\n",
  ]) assert.equal(hostPersistenceRisk(text, { script: true })?.kind, "host-persistence", text);
  assert.equal(hostPersistenceRisk("const child = spawn('node', ['server.js']); child.kill();", { script: true }), null);
  assert.equal(hostPersistenceRisk("process.stdout.write('ready');", { script: true }), null);
  // No scan claims that arbitrary runtimes/dynamic scripts are isolated by a text heuristic.
  assert.equal(hostPersistenceRisk("node preexisting-setup.mjs"), null);
});

test("host approval scanning stays bounded on large ordinary scripts and quoted inert text", () => {
  const text = "const note = 'example; Register-ScheduledTask';\n".repeat(15000);
  const start = performance.now();
  assert.equal(hostPersistenceRisk(text), null);
  assert.equal(hostPersistenceRisk(" ".repeat(200000) + "npm test"), null);
  assert.ok(performance.now() - start < 5000, "a sub-MB review must not freeze the app");
});
