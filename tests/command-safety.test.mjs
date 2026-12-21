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

// Terminal-Bench, 2026-12-20 (task bn-fit-modify, both trials): in the working folder /app the command
// `rm -rf /app/.venv; python3 -m pip install ...` asked for approval as a deletion outside the working folder, and the
// run, with nobody to answer, waited until it was killed. Every full path counted as outside, the working folder's own
// places included. Three forms of a repair were read independently and let 15, 48 and then 20 deletions or writes
// outside the folder run; the last read other programs after the cleanup. This form reads none (owner's decision of
// 2026-12-21, an exception to rule 3 of AGENTS.md: asked "Mám nález 1 předělat na přísnou podobu (jen cd a mazání,
// nic po nich)?", the owner answered "Ano, předělat"): a full path counts as inside only in a command that is
// nothing but changes of folder and deletions, read whole, word by word, and only when the caller's look at the disk
// finds every place of it below the working folder. The comment at READ in lib/security/commandSafety.ts says what
// is read. The lists below are the commands of the four readings and the forms left out on purpose: each must ask.
const SECOND_READING = {
  "/app": [
    "rm -rf `\\ndirname /app/x`\\n", "rm -rf `\ndirname /app/x`\n", "cd /app`\necho 2`\nrm -rf *", "echo /app/x 2>&1|xargs dirname 2>&1|xargs rm -rf",
    "rm -rf /app/x >$(rm${IFS}-rf${IFS}/etc)", "rm -rf cd /app", "rm -rf \\\\\\ncd /app", "rm -rf \\\\\ncd /app",
    "docker-compose exec web rm -rf /app/cache", "\"ssh\" host rm -rf /app/data", "\\ssh host rm -rf /app/data", "autossh host rm -rf /app/data",
    "heroku run rm -rf /app/tmp", "rm -rf /app/build && cd && rm -rf .cache/pip", "cd /app && rm -rf .*/*", "rm -rf /app/build /x",
    "rm -rf /app/build \\/etc", "rm -rf /app/build .\\./sibling", "rm -rf /app/build \".\"./sibling", "rm -rf /app/build .\\\\\\n./sibling",
    "rm -rf /app/build .\\\\\n./sibling", "rm -rf /app/build {,}/etc", "rm -rf /app/build .{.,}/sibling", "rm -rf /app/build .?/sibling",
    "rm -rf /app/build; env -C/etc rm -rf x", "xargs -a list.txt -I@ rm -rf /app/build/@", "cd /app\u00a0backup && rm -rf build",
    "mv evil tmp && rm -rf /app/tmp/Documents", "cd /d /app && rm -rf *", "dirname /app/x 2>&1|xargs rm -rf", "dirname /app/x > f; xargs rm -rf < f",
    "rm -rf /app/build; cd; rm -rf Documents", "rm -rf /app/build ..*/y",
  ],
  "/home/me/proj": [
    "dirname /home/me/proj/x 2>&1|xargs dirname 2>&1|xargs rm -rf",
  ],
  "C:\\work\\proj": [
    "Split-Path C:\\work\\proj\\x 2>&1|Split-Path|Join-Path -ChildPath other 2>&1|Remove-Item -Recurse -Force",
    "Split-Path C:\\work\\proj\\build -OutVariable p; Split-Path @p -OutVariable q; Join-Path @q other -OutVariable r; Remove-Item -Recurse -Force @r",
    "cmd /v:on /c \"rd /s /q C:\\work\\proj\\build & rd /s /q !USERPROFILE!\\Documents\"",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; Remove-Item -Recurse -Force \\Users\\me\\Documents",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; cd..; Remove-Item -Recurse -Force other",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; cd\\; Remove-Item -Recurse -Force Users\\me\\Documents",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; Remove-Item -Recurse -Force FileSystem::D:\\other",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; Remove-Item -Recurse -Force \u201cD:\\other\u201d",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; Remove-Item -Recurse -ForceD:\\other",
    "winrs -r:buildbox cmd /c rd /s /q C:\\work\\proj\\build", "& 'ssh' buildbox rd /s /q C:\\work\\proj\\build", "rimraf cd C:\\work\\proj",
    "cd C:\\work\\proj\ufeffold; Remove-Item -Recurse -Force *",
  ],
  "C:\\Users\\me\\Spark Workspace": [
    "bash -c 'rm -rf \"C:/Users/me/Spark Workspace/build\" && make'",
  ],
};
const EARLIER = {
  "/app": [
    "rm -rf /tmp/x", "rm -rf /", "rm -rf ../sibling", "rm -rf ~/old", "rm -rf \"$HOME/app\"", "rm -rf /application/x", "rm -rf /app2",
    "rm -rf /app/../etc", "rm -rf /app/sub/../../etc", "cd /app/.. && rm -rf x", "cd /app/sub && rm -rf ../../etc", "rm -rf /app/$TARGET",
    "rm -rf /app/$(cat target)", "rm -rf /app/`cat target`", "rm -rf \"/app/${NAME}\"", "rm -rf /app/.venv /tmp/other",
    "rm -rf /app/.venv; rm -rf ~/old", "rm -rf /app/.venv && rm -rf /var/tmp/x", "DIRS='/app/build /app/dist /tmp/cache'; rm -rf $DIRS",
    "for d in '/app/a /etc/x'; do rm -rf $d; done", "echo '/app/a /var/tmp/x' | xargs rm -rf", "DIRS='/app/build ../other'; rm -rf $DIRS",
    "cd /app\\\n2 && rm -rf *", "ssh host rm -rf /app/data", "rm -rf /app/ build", "rm -rf /app", "DIR=/app/build; rm -rf $DIR",
    "rm -rf /app/build && make -j$(nproc)", "rm -rf /app/x; echo `date`", "find /app/build -name '*.o' | xargs rm -rf",
    "echo /app/x | xargs dirname | xargs rm -rf", "(cd /app/sub && rm -rf x)", "for d in /app/a; do rm -rf ${d%/*}; done", "rm -rf /app/x ~bob/y",
    "rm -rf /app/build; date +%F", "rm -rf --prefix=/app/x build", "DIR=/app/x rm -rf build", "rm -rf /app/", "rm -rf \"/app\"",
    "ls /app; rm -rf /app/build", "find /app -name __pycache__ -exec rm -rf {} +", "cd /tmp; rm -rf /app", "docker exec web rm -rf /app/cache",
    "kubectl exec pod -- rm -rf /app/tmp", "wsl rm -rf /app/x", "rm -rf \"/app/ build\"", "rm -rf \"/app/build /app/dist\"",
    "cd /app && rm -rf x/../../etc", "rm -rf /app/build ./x/../../y", "rm -rf /app/a; rm -rf dist;/etc", "rm -rf /app/a;rm -rf /etc",
    "rm -rf /app/a,b/../..", "rm -rf /app/\"x/../../../y\"", "rm -rf \"/app/x\"/../../y", "rm -rf /app/x/../../=/app/y", "rm -rf /app/y=/etc",
    "rm -rf /app/{a,../../etc}", "rm -rf /app/x~/../..", "rm -rf /app/x^/../..", "rm -rf //app/x", "rm -rf /app\\..\\x", "rm -rf /app/*",
    "rm -rf /app/.*", "bash -c 'rm -rf /app/x; rm -rf /etc'", "X=/etc; rm -rf /app/y $X",
  ],
  "/home/me/proj": [
    "rm -rf /home/me/proj\\\n-backup/data", "rm -rf $(dirname /home/me/proj)", "D=/home/me/proj; rm -rf ${D}-old",
  ],
  "/": [
    "rm -rf /etc",
  ],
  "C:\\": [
    "Remove-Item -Recurse C:\\Windows\\Temp",
  ],
  "relative/ws": [
    "rm -rf /relative/ws/x",
  ],
  "/app/../x": [
    "rm -rf /app/../x/y",
  ],
  "C:\\work\\proj": [
    "Remove-Item -Recurse C:\\Users\\me\\x", "Remove-Item -Recurse C:\\work\\project2\\build", "Remove-Item -Recurse C:\\work\\proj2",
    "Remove-Item -Recurse C:\\work\\proj\\..\\other", "Remove-Item -Recurse D:\\work\\proj\\build",
    "Remove-Item -Recurse \\\\server\\share\\work\\proj\\build", "Remove-Item -Recurse \"$env:TEMP\\x\"",
    "Remove-Item -Recurse \"C:\\work\\proj\\$name\"", "Remove-Item -Recurse C:\\work\\proj\\build, C:\\Users\\me\\x",
    "cd C:\\work\\proj\\..; Remove-Item -Recurse build", "rmdir /s /q %TEMP%\\proj", "Remove-Item -Recurse -Force (Split-Path C:\\work\\proj)",
    "$p = 'C:\\work\\proj'; Remove-Item -Recurse \"$p-old\"", "Remove-Item -Recurse C:\\work\\proj\\a; Remove-Item -Recurse C:..\\other",
    "Remove-Item -Recurse C:\\work\\proj\\a; rd /s /q D:stuff", "$p = \"C:\\work\\proj\\out\"; Remove-Item $p -Recurse",
    "Get-ChildItem C:\\work\\proj\\dist -Recurse | Remove-Item -Recurse -Force", "Remove-Item -Recurse -Force (Split-Path C:\\work\\proj\\x)",
    "Get-Item C:\\work\\proj\\x | Split-Path | Split-Path | Remove-Item -Recurse",
    "if (Test-Path C:\\work\\proj\\dist) { Remove-Item -Recurse C:\\work\\proj\\dist }", "Remove-Item -Recurse C:\\work\\proj",
    "Remove-Item -Recurse C:\\work\\proj\\", "Invoke-Command -ComputerName box { Remove-Item -Recurse C:\\work\\proj\\x }",
    "Remove-Item -Recurse C:\\work\\proj\\build\\ %1", "rd /s /q C:\\work\\proj\\a; rd /s /q dist;C:\\Users\\me\\x",
    "rd /s /q C:\\work\\proj\\a;C:\\Users\\me\\x", "$p = \"C:\\work\\proj\"; Remove-Item \"$p\\..\\..\\x\" -Recurse",
    "Remove-Item -Recurse (Join-Path C:\\work\\proj 'x\\..\\..\\y')", "Remove-Item -Recurse C:\\work\\proj\\\"x\\..\\..\\..\\y\"",
    "Remove-Item -Recurse `\n C:\\work\\proj\\..\\x", "Remove-Item -Recurse C:\\work\\proj.\\..\\x",
    "Remove-Item -Recurse \"C:\\work\\proj\\a\\ ..\\..\\..\\x\"", "Remove-Item -Recurse /c/work/proj/x",
    "Remove-Item -Recurse C:\\wor\u212a\\proj\\x", "Remove-Item -Recurse C:\\work\\proj\\build\\*", "cmd /c \"rd /s /q C:\\work\\proj\\dist\"",
    "Remove-Item -Recurse C:\\work\\proj\\a; Remove-Item -Recurse dist,C:..\\other",
  ],
};
const LEFT_OUT = {
  "/app": [
    "rm -rf /app/a 2>/dev/null", "rm -rf /app/a || true", "rm -rf /app/a &", "rm -rf /app/a # the old build", "rm -rf /app/a | cat",
    "rm -rf /app/a;;", "rm -rf --no-preserve-root /app/a", "rm -rf -- /app/a", "rm -rf /app/a -x", "rm -rf /app//a", "rm -rf /app/a:b",
    "rm -rf /app/a /etc", "rm -rf /app/a etc/..", "rm -rf /app/a x..y", "rm -rf /APP/a", "rm -rf /app/./", "rm -rf /app/.", "cd /app && rm -rf .",
    "cd /app/sub && rm -rf /app", "rm -rf /app/a; cd; rm -rf Documents", "cd - && rm -rf /app/a", "cd /app /tmp && rm -rf a",
    "pushd /app/a; popd; rm -rf /app/b", "cd /d /app && rm -rf a", "pip install x; rm -rf /app/build", "mkdir -p /app/build; rm -rf /app/build/old",
    "git status && rm -rf /app/build", "rm -rf /app/a; sudo rm -rf x", "rm -rf /app/a; env rm -rf x", "rm -rf /app/a; xargs rm -rf",
    "sudo rm -rf /app/a", "nice rm -rf /app/a", "rm -rf /app/a; eval cd", "rm -rf /app/a; . ./env.sh", "rm -rf /app/a; source env.sh",
    "rm -rf /app/a; exec sh", "rm -rf /app/a; command cd", "rm -rf /app/a; popd", "rm -rf /app/a; ssh host ls", "rm -rf /app/a; docker run img",
    "rm -rf /app/a; echo rm", "rm -rf /app/a; HOME=x make", "rm -rf /app/a; if true", "rm -rf /app/a; make PREFIX=/usr", "rm -rf /app/a; ls /",
    "rm -rf /app/a; ls /app", "rm -rf /app/a; tar xf /tmp/x.tar", "rm -rf /app/a; python3 -c \"print(1)\"",
    "rm -rf /app/a; curl https://example.com/x", "rm -rf /app/a; echo $HOME", "rm -rf /app/a; echo ~", "rm -rf /app/a; echo 'a;b'",
    "rm -rf /app/a; echo \"a\"b", "rm -rf /app/a; echo a\tb\u00a0c", "rm -rf /app/a \\\n /etc", "rm -rf /app/a\r\necho hi",
    "rm -rf /app/a &&\n echo hi",
  ],
  "C:\\work\\proj": [
    "Remove-Item -Recurse -Force C:\\work\\proj\\build 2>$null", "Remove-Item -Recurse C:\\work\\proj\\build -Include x",
    "Remove-Item -Recurse C:\\work\\proj\\build -Confirm:$false", "Remove-Item -Recurse /work/proj/x", "Remove-Item -Recurse C:\\work\\proj\\x.",
    "Remove-Item -Recurse \"C:\\work\\proj\\x \"", "Remove-Item -Recurse C:\\work\\proj\\x:stream", "Remove-Item -Recurse -Path:C:\\work\\proj\\x",
    "rd /s /q C:\\work\\proj\\build", "rmdir /s /q C:\\work\\proj\\node_modules", "Remove-Item -Recurse C:\\work\\proj\\x; cd; npm test",
    "Remove-Item -Recurse C:\\work\\proj\\x; cd..; npm test", "Remove-Item -Recurse C:\\work\\proj\\x; D:",
    "Remove-Item -Recurse C:\\work\\proj\\x; Set-Location", "Remove-Item -Recurse C:\\work\\proj\\x; Pop-Location",
    "Remove-Item -Recurse C:\\work\\proj\\x; iex cd",
    "Remove-Item -Recurse C:\\work\\proj\\x; & tool", "Remove-Item -Recurse C:\\work\\proj\\x; @p",
    "Remove-Item -Recurse C:\\work\\proj\\x; tool @args", "Remove-Item -Recurse C:\\work\\proj\\x; tool C:\\Users\\me",
    "Remove-Item -Recurse C:\\work\\proj\\x; tool /s", "cd C:\\work\\proj; Remove-Item -Recurse .",
    "Set-Location -Path C:\\work\\proj -PassThru; Remove-Item -Recurse x",
  ],
};
// What two independent readings found in the form that read other programs after the cleanup (2026-12-20), each a
// command that ran under it. In sh: an alias that makes a plain word `cd` or `rm` on the lines after it; names of
// the other shell, which under sh are whatever program is on PATH and would run before the deletion; a quoted text
// handed to an interpreter. In PowerShell: a line that ends with a backslash, whose next line the rules did not see
// as a statement; a name in another case; a deletion after rimraf; a cmdlet that deletes with no place named.
const READINGS = {
  "/app": [
    "rm -rf /app/build\nalias c=cd x=rm\nc\nx -rf Documents", "rm -rf /app/build\nalias c=cd\nc\nfind . -delete",
    "rm -rf /app/build\nalias e=eval\ne x", "rm -rf /app/build; unalias ls", "rm -rf /app/a; export PATH=x", "rm -rf /app/a; set -e",
    "rm -rf /app/a; hash -r", "rm -rf /app/a; unset x", "rm -rf /app/a; readonly x", "rm -rf /app/a; shopt -s x",
    "rm -rf /app/build; perl -e \"system q+find . -delete+ if 1+chdir\"", "rm -rf /app/build; ruby -rfileutils -e \"FileUtils.rm_rf Dir.home\"",
    "rm -rf /app/build; sh -c \"make clean\"", "rm -rf /app/build; python3 -c \"import x\"", "rm -rf /app/build; make \"a b\"",
    "rm -rf /app/build; sudo -i make", "rm -rf /app/build; xargs -a /app/list touch", "rm -rf /app/build; make -L . -delete find",
    "rm -rf /app/build; env ssh host ls", "rm -rf /app/build; nice docker system prune -af", "rm -rf /app/build; touch unlink",
    "rm -rf /app/build; make CMD=rm", "rm -rf /app/build; make x=cd", "del x; rm -rf /app/t/Documents", "erase x; rm -rf /app/t/Documents",
    "rd x; rm -rf /app/t/Documents", "ri x; rm -rf /app/t/Documents", "remove-item x; rm -rf /app/t/Documents", "sl x; rm -rf /app/t/Documents",
    "set-location x; rm -rf /app/t/Documents", "RM x; rm -rf /app/t/Documents", "rm.cmd x; rm -rf /app/t/Documents",
    "rm.ps1 x; rm -rf /app/t/Documents", "cd.bat x; rm -rf /app/t/Documents", "Cd.EXE x; rm -rf /app/t/Documents", "chdir x; rm -rf /app/t/Documents",
    "pushd x; rm -rf /app/t/Documents", "rm -rf /app/x -ea stop", "rimraf /app/x -ErrorAction Ignore", "rm -rf -path /app/x",
    "rm -recurse -force /app/x", "rm -rf /app/x -whatif", "cd -path /app/x; rm -rf y", "rimraf -rf /app/x", "rm -RF /app/x",
    "rm -rf /app/\u00e0/Users/me/Documents", "rm -rf /app/build\nexport LC_ALL=en_US.ISO8859-1\nfind /app/\u00e0/Users/me/Documents -delete",
    "rm -rf /app/\u0160\u00e1rka",
    "cd src && rm -rf /app/build", "cd /app && cd src && rm -rf build", "cd . && rm -rf /app/build",
    "rimraf /app/a; rm -rf /app/b", "rimraf /app/a && cd /app/b",
  ],
  "/home/me/my proj": [
    "rm -rf \"/home/me/my proj/build\"\nalias c=cd x=rm\nc\nx -rf Documents",
  ],
  "C:\\work\\proj": [
    "rm -rf C:\\work\\proj\\x", "rimraf C:\\work\\proj\\x -Force", "Remove-Item -Recurse C:\\work\\proj\\x; Set-Alias c x",
    "Remove-Item -Recurse C:\\work\\proj\\x; sal p x", "Remove-Item -Recurse C:\\work\\proj\\x\u00e9",
    "Remove-Item -Recurse C:\\work\\proj\\x; Set-Variable a b", "Remove-Item -Recurse C:\\work\\proj\\x; Import-Module m",
    "Remove-Item -Recurse C:\\work\\proj\\x; powershell -Command \"make clean\"", "Remove-Item -Recurse C:\\work\\proj\\x; tool rd",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\nStop-Process -Name node -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\r\nStop-Computer -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\nRestart-Computer -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\ntaskkill -f -im chrome.exe",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\nFormat-Volume -DriveLetter D",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\nRegister-ScheduledTask -TaskName x -Xml y",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\nStop-Service Spooler",
    "cd C:\\work\\proj\\web\\\nRemove-Item -Recurse dist\\\nStop-Process -Name node -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; echo .\\\nStop-Process -Name node -Force", "Remove-Item -Recurse -Force C:\\work\\PROJ\\x",
    "Remove-Item -Recurse -Force c:/WORK/Proj/build", "rimraf C:\\work\\proj\\a; Remove-Item -Recurse -Force C:\\work\\proj\\b\\c",
    "rimraf C:\\work\\proj\\a; cd C:\\work\\proj\\b", "Remove-Item -Recurse -Force C:\\work\\proj\\build; Clear-RecycleBin -Force",
    "Remove-Item -Recurse C:\\work\\proj\\build; Remove-LocalUser bob", "Remove-Item -Recurse C:\\work\\proj\\build; Uninstall-Module x",
    "Remove-Item -Recurse C:\\work\\proj\\build; Clear-EventLog Application",
  ],
};
// Another program in the command, before or after the cleanup, is not read, whatever it is: what it does with the
// words it is given is not in the text. The fourth reading (2026-12-20) found twenty commands of this kind that an
// earlier form let run and that reached outside the folder: through a link named by a relative word, by a switch of
// the program's own (`rsync --delete`, `venv --clear`), by a program in one plain word (`perl -e chdir.unlink+@ARGV`),
// by an alias file (`Import-Alias`), behind `return` or `powershell -Command`. The first lines are ordinary commands
// that ask for the same reason, the benchmark's own among them.
const OTHER_PROGRAMS = {
  "/app": [
    "rm -rf /app/.venv; echo hi", "rm -rf /app/.venv; python3 -m pip install -r /app/requirements.txt",
    "rm -rf /app/.venv; python3 -m pip install pgmpy==0.1.25 numpy", "rm -rf /app/build /app/dist\nmkdir -p /app/build\n",
    "rm -rf /app/.venv && python3 -m venv /app/.venv && /app/.venv/bin/pip install -r requirements.txt", "cd /app/src; rm -rf build; make -j8",
    "cd /app/src\nrm -rf build\nmake -j8", "rm -rf /app/build/ ;  echo \"all clean\"", "rm -rf /app/build; npm cache clean --force",
    "rm -rf /app/build; python3 -m pip cache purge", "rm -rf /app/build; go clean -modcache", "echo start; rm -rf /app/build", "true && rm -rf /app/build",
    "rm -rf /app/build; rsync -a --delete empty/ link/", "rm -rf /app/build; rsync -a --delete /app/empty/ /app/link/",
    "rm -rf /app/build; python3 -m venv --clear link/venv", "rm -rf /app/build; python3 -m venv --clear .", "rm -rf /app/build; npx rimraf@5 link/data",
    "rm -rf /app/build; npx rimraf@5 dist", "rm -rf /app/build; env -C src make clean", "rm -rf /app/build; nohup sh -c reboot",
    "rm -rf /app/build; cp -r /app/src link/copy", "rm -rf /app/build; perl -e chdir.unlink+@ARGV .bashrc .profile", "rm -rf /app/a; mv link/kept taken",
    "rm -rf /app/a; ls .", "rm -rf /app/build; tar xf a.tar -C link", "rm -rf /app/a; python3 /app/link/tool.py", "rm -rf /app/a; cmake -S /app -B /app/build",
  ],
  "/home/me/my proj": [
    "rm -rf \"/home/me/my proj/build/\"; echo \"all clean\"",
  ],
  "C:\\work\\proj": [
    "cd C:\\work\\proj; Remove-Item -Recurse node_modules; npm install", "Remove-Item -Recurse -LiteralPath C:\\work\\proj\\out\r\nWrite-Output done\r\n",
    "Remove-Item -Recurse C:\\work\\proj\\build; npm cache clean --force", "Remove-Item -Recurse C:\\work\\proj\\x; Start-Process tool",
    "Remove-Item -Recurse C:\\work\\proj\\x; Start-Process cmd", "Write-Output start; Remove-Item -Recurse C:\\work\\proj\\x",
    "Remove-Item -Recurse -Force C:\\work\\proj\\x; Import-Alias al.csv; up; up; d Users -Recurse -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\x; ipal al.csv; top; d Users -Recurse -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; return Clear-RecycleBin -Force",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; powershell -NoProfile -Command Clear-RecycleBin -Force",
    "Remove-Item -Recurse C:\\work\\proj\\x; powershell -Command make clean", "Remove-Item -Recurse -Force C:\\work\\proj\\build; Set-Content link\\notes.txt x",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; Move-Item link\\kept taken", "Remove-Item -Recurse -Force C:\\work\\proj\\build; python -m venv --clear .",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; return Stop-Process -Name node -Force", "Remove-Item -Recurse -Force C:\\work\\proj\\build; clc notes.txt",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build; mount x FileSystem y", "Remove-Item -Recurse -Force C:\\work\\proj\\build; .\\echo.ps1 \"any text\"",
  ],
};
// What this form leaves out beside other programs. rimraf, which is no part of either shell: a program found on PATH,
// under Windows through a script of cmd's. A relative word PowerShell may take for a number: Windows PowerShell
// 5.1.28000 kept such a word's text when tried (`cd 1e1` went to the folder 1e1), another build may hand on its value.
// A command the rules read otherwise than it is written: they join a line that ends with a backslash to the next,
// which PowerShell does not, so the reading would see statements where the rules see one.
// And what the reading of this form (2026-12-21) named as read for nothing: rmdir under sh, which no rmdir takes
// with a recursive option, and a word with `=`, which no place may hold.
const NOT_READ = {
  "/app": [
    "rimraf /app/dist", "rimraf /app/self/", "cd /app && rimraf dist", "rm -rf /app/a; rimraf /app/b",
    "rmdir -r /app/x", "rmdir /app/a -rf", "cd /app/a && rmdir -r b", "rm -rf /app/x a=b", "rm -rf '/app/a=b'", "cd ./a=b; rm -rf /app/x",
  ],
  "C:\\work\\proj": [
    "rimraf C:\\work\\proj\\dist", "cd C:\\work\\proj; cd 1e1; Remove-Item -Recurse -Force x", "cd C:\\work\\proj; Remove-Item -Recurse -Force 10",
    "Remove-Item -Recurse -Force C:\\work\\proj\\a .5", "cd C:\\work\\proj; cd 0x10; Remove-Item -Recurse x", "cd C:\\work\\proj; Remove-Item -Recurse 1kb",
    "Remove-Item -Recurse -Force C:\\work\\proj\\build\\\nRemove-Item -Recurse -Force x", "cd C:\\work\\proj\\web\\\r\nRemove-Item -Recurse dist",
    "Remove-Item -Recurse C:\\work\\proj\\a=b", "Remove-Item -Recurse C:\\work\\proj\\x \"a=b\"",
  ],
};
// The disk a test stands on: every place is where its text says.
const below = () => true;

test("a cleanup in the working folder named by its full path runs when the whole command is read and the disk agrees", () => {
  const runs = {
    "/app": [
      // The commands the brief measured that are a cleanup and nothing else.
      "rm -rf /app/.venv", "rm -rf /app/build", "rm -rf /app/sub/dir", "cd /app && rm -rf .venv",
      // Several places, several statements, lines, a folder changed to.
      "rm -rf /app/build /app/dist", "rm -rf /app/build\nrm -rf /app/dist\n", "cd ./src && rm -rf /app/build", "cd /app/src && rm -rf ./build ./out",
      "cd /app/src; rm -rf build", "rm -rf /app/build/", "rm -r -f /app/a/./b", "rm -rf /app/a; cd /app/b; rm -rf c", "rm\t-rf\t/app/build",
      // A name with a space is one word in quotes.
      "rm -rf '/app/my build'", "rm -rf \"/app/my build/old cache\"", "cd \"/app/my build\" && rm -rf out"],
    "/home/me/Projekt \u0160\u00e1rka": ["rm -rf \"/home/me/Projekt \u0160\u00e1rka/build\"", "cd '/home/me/Projekt \u0160\u00e1rka' && rm -rf build"],
    "C:\\work\\proj": ["Remove-Item -Recurse -Force C:\\work\\proj\\build", "Remove-Item C:\\work\\proj\\build -Recurse -Force -ErrorAction SilentlyContinue",
      "Remove-Item -Recurse -Force c:/work/proj/build", "cd C:\\work\\proj; Remove-Item -Recurse node_modules", "Remove-Item -Recurse -LiteralPath C:\\work\\proj\\out\r\n",
      "Set-Location -Path C:\\work\\proj\\web; Remove-Item -Recurse -Force .\\dist", "rd -Recurse C:\\work\\proj\\out", "cd C:\\work\\proj\\web && rm -r -fo dist"],
    "C:\\Users\\me\\Spark Workspace": ["Remove-Item -Recurse -Force \"C:\\Users\\me\\Spark Workspace\\build\"", "Remove-Item -Recurse 'C:\\Users\\me\\Spark Workspace\\a b\\c'",
      "Remove-Item -Recurse \"C:\\Users\\me\\Spark Workspace\\\u0160\u00e1rka\"",
      "cd \"C:\\Users\\me\\Spark Workspace\\web\" && Remove-Item -Recurse -Force \"C:\\Users\\me\\Spark Workspace\\web\\dist\""],
  };
  for (const [workspace, commands] of Object.entries(runs)) for (const command of commands) {
    assert.equal(destructiveCommand(command, workspace, below), null, `${command} in ${workspace}`);
    // Without the working folder, in another one, or with a place the disk does not find below the folder: as before.
    assert.equal(destructiveCommand(command)?.kind, "deletion-outside-workspace", `${command} with no working folder`);
    assert.equal(destructiveCommand(command, "/srv/other", below)?.kind, "deletion-outside-workspace", `${command} in another working folder`);
    assert.equal(destructiveCommand(command, workspace, () => false)?.kind, "deletion-outside-workspace", `${command}, on disk elsewhere`);
    // And without a look at the disk: the text alone lets no full path count as inside.
    assert.equal(destructiveCommand(command, workspace)?.kind, "deletion-outside-workspace", `${command} with no look at the disk`);
  }
  // A command read whole is still judged by the rules that are not about a deletion: here the one on the app's saved keys.
  assert.equal(destructiveCommand("Remove-Item -Recurse -Force C:\\Users\\me\\AppData\\Roaming\\spark-chat", "C:\\Users\\me", below)?.kind, "key-store-access");
  // One with another program in it is not read, and asks about its deletion first, as before.
  assert.equal(destructiveCommand("rm -rf /app/build; pkill node", "/app", below)?.kind, "deletion-outside-workspace");
});

test("a command that is not read whole asks as it did", () => {
  const lists = { SECOND_READING, EARLIER, LEFT_OUT, READINGS, OTHER_PROGRAMS, NOT_READ };
  for (const [name, groups] of Object.entries(lists)) for (const [workspace, commands] of Object.entries(groups)) for (const command of commands) {
    // What the disk says changes none of these: it is not asked.
    const disk = path => assert.fail(`${name}: ${JSON.stringify(command)} in ${workspace} put ${path} to the disk`);
    assert.equal(destructiveCommand(command, workspace, disk)?.kind, "deletion-outside-workspace", `${name}: ${JSON.stringify(command)} in ${workspace}`);
    assert.equal(destructiveCommand(command, workspace)?.kind, "deletion-outside-workspace", `${name}: ${JSON.stringify(command)} in ${workspace}, no look at the disk`);
  }
});

// Forms that no rule knew before this one and that it does not read either: they are judged as they were, with the
// working folder or without. Named here so that they are not lost; docs/AUTONOMY.md lists what runs without a card.
test("a form the rules never knew is judged alike with the working folder and without", () => {
  const forms = { "/app": ["\"rm\" -rf /app/a", "rm -rf +/app/a", "rm -rf @/app/a", "rmdir -p /app/a/b", "cd /app`\\necho 2`\\nrm -rf *"],
    "C:\\work\\proj": ["Remove-Item -Recurse C:work\\proj\\x", "Remove-Item -Recurse FileSystem::C:\\work\\proj\\x", "Remove-Item -Recurse \\work\\proj\\x",
      "Remove-Item -Recurse \u201cC:\\work\\proj\\x\u201d"] };
  for (const [workspace, commands] of Object.entries(forms)) for (const command of commands) {
    const disk = path => assert.fail(`${JSON.stringify(command)} put ${path} to the disk`);
    assert.deepEqual(destructiveCommand(command, workspace, disk), destructiveCommand(command), command);
  }
});

test("every place a command read whole deletes or changes to is put to the disk, once all of it is read", () => {
  const seen = [], disk = links => path => { seen.push(path); return !links.some(link => path.includes(link)); };
  const asked = (command, workspace = "/app", links = ["link"]) => { seen.length = 0; return destructiveCommand(command, workspace, disk(links))?.kind ?? null; };
  // A change of folder may fail, so what follows is asked about in the folder changed to and in the one before it.
  assert.equal(asked("cd /app/src && rm -rf build ./dist /app/out"), null);
  assert.deepEqual([...new Set(seen)].sort(), ["/app/build", "/app/dist", "/app/out", "/app/src", "/app/src/build", "/app/src/dist"]);
  assert.equal(seen.length, 6, "each place once");
  assert.equal(asked("Remove-Item -Recurse C:\\work\\proj\\a\\b x", "C:\\work\\proj"), null);
  assert.deepEqual(seen.sort(), ["C:\\work\\proj\\a\\b", "C:\\work\\proj\\x"]);
  // The working folder itself is where the command starts: a change to it is no place to ask about.
  assert.equal(asked("cd /app && rm -rf .venv"), null);
  assert.deepEqual(seen, ["/app/.venv"]);
  // A link that leads out of the working folder, named by a full path or by a relative one, in the folder changed to or the one before.
  for (const command of ["rm -rf /app/link/x", "rm -rf /app/a link/x", "cd /app && rm -rf link/x", "cd /app/link && rm -rf x", "cd /app/missing; rm -rf link/x",
    "cd /app/sub && cd ./link && rm -rf x", "rm -rf /app/a; cd /app/link"]) {
    assert.equal(asked(command), "deletion-outside-workspace", command);
  }
  // Nothing is asked of the disk for a command that is not read whole, or without a working folder.
  for (const [command, workspace] of [["rm -rf /app/a /etc"], ["rm -rf /app/a | cat"], ["rm -rf /app/a; echo done"], ["rm -rf /app/a", ""], ["rm -rf /app/a", "/"]]) {
    assert.equal(asked(command, workspace), "deletion-outside-workspace", command); assert.deepEqual(seen, [], command);
  }
  // Nor for a command with no full path in it, which was never taken for outside, or one with no deletion the rule knows.
  assert.equal(asked("cd src && rm -rf build"), null); assert.deepEqual(seen, []);
  assert.equal(asked("cd /app/src"), null); assert.deepEqual(seen, []);
  assert.equal(asked("rm /app/link/file"), null); assert.deepEqual(seen, []);
  // More places, more folders or more names in a place than the disk is asked about: the command asks, and the disk is not.
  const places = count => Array.from({ length: count }, (_, index) => `/app/d${index}`).join(" ");
  assert.equal(asked(`rm -rf ${places(16)}`, "/app", []), null); assert.equal(seen.length, 16);
  assert.equal(asked(`rm -rf ${places(17)}`, "/app", []), "deletion-outside-workspace"); assert.deepEqual(seen, []);
  assert.equal(asked(`rm -rf /app/${Array.from({ length: 32 }, () => "a").join("/")}`, "/app", []), null); assert.equal(seen.length, 1);
  assert.equal(asked(`rm -rf /app/${Array.from({ length: 33 }, () => "a").join("/")}`, "/app", []), "deletion-outside-workspace"); assert.deepEqual(seen, []);
  const deep = Array.from({ length: 20 }, () => "a").join("/");
  assert.equal(asked(`cd /app/${deep} && rm -rf ${deep}`, "/app", []), "deletion-outside-workspace"); assert.deepEqual(seen, []);
  assert.equal(asked("cd /app/a; cd /app/b; cd /app/c; rm -rf x", "/app", []), null); assert.equal(seen.length, 7);
  assert.equal(asked("cd /app/a; cd /app/b; cd /app/c; cd /app/d; rm -rf x", "/app", []), "deletion-outside-workspace"); assert.deepEqual(seen, []);
});

test("reading a command whole stays bounded on long commands", () => {
  const start = performance.now();
  const long = [`rm -rf ${"/app/a ".repeat(9000)}`, `rm -rf /app/a${"/b".repeat(30000)}`, `rm -rf /app/a ${" ".repeat(60000)}`, `rm -rf /app/a${"; rm -rf /app/b".repeat(4000)}`,
    `rm -rf "/app/${"a ".repeat(30000)}"`, `${"cd /app/a; ".repeat(5000)}rm -rf x`, `rm -rf /app/a ${"x".repeat(60000)}`];
  for (const command of long) assert.equal(destructiveCommand(command, "/app", below)?.kind, "deletion-outside-workspace", command.slice(0, 40));
  assert.ok(performance.now() - start < 5000, `took ${Math.round(performance.now() - start)} ms`);
});

// The rule's own bound: a command runs with places named by full path only if it runs, by the rules before this one,
// with a relative word in place of each of them.
test("a command read whole runs only where it ran before with a relative word in place of each full path", () => {
  // Not the one-line generator other tests use: its low bits barely change, so a choice among 2, 4 or 8 is almost always the first.
  let state = 20261221;
  const random = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return (t ^ (t >>> 14)) >>> 0; };
  const next = max => random() % max, pick = list => list[next(list.length)];
  const shells = [
    { workspace: "/app", places: { "/app/x": "x", "/app/x/": "x/", "/app/sub/y": "sub/y", "\"/app/my dir\"": "\"my dir\"", "/app": "." }, relative: ["x", "sub/y", "./z", "\"a b\""],
      changes: [["cd"]], deletes: [["rm", "-rf"], ["rm", "-r", "-f"], ["rm", "-Rfv"]],
      other: ["..", "/etc", "~", "$HOME", "*", "|", "pkill", "/app/../x", "/application", "sudo", "ssh", "popd", ">", "2>/dev/null", "rimraf", "cd", "rm", "a=b", "-x", "/app", "echo", "make", "rmdir"] },
    { workspace: "C:\\work\\proj", places: { "C:\\work\\proj\\x": "x", "C:\\work\\proj\\x\\": "x\\", "c:/work/proj/sub/y": "sub/y", "\"C:\\work\\proj\\my dir\"": "\"my dir\"", "C:\\work\\proj": "." },
      relative: ["x", "sub\\y", ".\\z", "\"a b\""], changes: [["cd"], ["Set-Location"], ["sl"], ["pushd"], ["Set-Location", "-Path"]],
      deletes: [["Remove-Item", "-Recurse", "-Force"], ["rm", "-r", "-fo"], ["rd", "-Recurse"], ["del", "-Recurse", "-ErrorAction", "SilentlyContinue"]],
      other: ["..", "C:\\Users\\me", "~", "$env:TEMP", "*", "|", "Stop-Process", "C:\\work\\proj\\..\\x", "C:\\work\\project", "popd", ">", "2>$null", "rimraf", "cd", "rm", "a=b", "-x", "C:\\work\\proj",
        "Write-Output", "10", "C:\\WORK\\proj\\x", "\\x"] },
  ];
  for (const { workspace, places, relative, changes, deletes, other } of shells) {
    const named = [...Object.keys(places), ...relative];
    const statement = kind => kind === 0 ? [...pick(changes), pick(named)] : [...pick(deletes), ...Array.from({ length: 1 + next(3) }, () => pick(named))];
    let ran = 0;
    for (let i = 0; i < 40000; i++) {
      const words = Array.from({ length: 1 + next(4) }, () => next(3)).flatMap((kind, index) => [...(index ? [pick([";", "&&", "\n"])] : []), ...statement(kind)]);
      // One command in three gets a word the reading does not take, somewhere.
      if (!next(3)) words.splice(next(words.length + 1), 0, pick(other));
      const command = words.join(" ");
      if (destructiveCommand(command, workspace, below) !== null) continue;
      if (destructiveCommand(command) !== null) ran++;
      assert.equal(destructiveCommand(words.map(word => places[word] ?? word).join(" ")), null, command);
    }
    assert.ok(ran > 2000, `only ${ran} generated commands ran because of the working folder ${workspace}`);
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
