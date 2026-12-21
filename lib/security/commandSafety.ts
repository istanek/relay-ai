import type { CommandRisk } from "../types";

/**
 * Commands that end other processes, delete outside the workspace, change the machine, reach for the app's saved keys or
 * hide what they do wait for a human even in Auto mode. Observed 2026-09-22: while debugging a browser check, a bot in
 * Auto mode ran `Stop-Process -Force` against every Chrome process outside Program Files. This is a review heuristic over
 * the command text: not an OS sandbox, and not a classifier of every dangerous command. Ordinary build, test and
 * in-workspace cleanup commands must keep running without a prompt, or Auto mode stops being Auto.
 *
 * Two rules from the adversarial review of the first version: a verb counts only in command position (statement start,
 * after a pipe, a subshell or a call operator), so `grep -rn pkill` or `git commit -m "reboot"` never pause; and the
 * target of a deletion is judged over the whole command, because the path usually sits in another statement
 * (`Get-ChildItem C:\x | Remove-Item -Recurse`, `cd ~/old; rm -rf .`, `$p = "C:\x"; Remove-Item $p -Recurse`).
 *
 * One rule looks beyond the text: a cleanup that names the working folder's own places by full path counts as inside
 * only when the caller's look at the disk agrees (READ below).
 *
 * The key-store rule (keyStoreReach) is judged over the whole text and the decoded body of an -EncodedCommand,
 * also for a stdio MCP server's command and folders (mcpServerReach) and a script a model writes (lib/tools/toolApprovals.ts);
 * what passes it is listed below.
 */
// Backtick, backslash and caret line continuations are joined first, so a path on the next line still belongs to its command.
const CONTINUATION = /(?:`|\\|\^)\r?\n\s*/g;
// cmd's caret escapes the next character (power^shell) and PowerShell's backtick one inside a word or path
// (Get-Con`tent, spark`-chat): the shell drops both, so every rule judges the text without them.
const unescape = (text: string) => text.replace(CONTINUATION, " ").replace(/\^(?=[^\r\n])/g, "").replace(/(?<=[\w.:\\/-])`(?=[\w.:\\/-])/g, "");
// Statements: `;`, `&&`, `||`, newline. A `|` pipeline stays one statement. No leading `\s*`: tried at every space of a
// long run of spaces, it made a split take seconds on 60 KB; callers trim.
const STATEMENT = /(?:;|&&|\|\||\r?\n)\s*/;
// Where a command word may start: statement start, after a pipe, a subshell or a call operator, optionally through sudo.
const AT = String.raw`(?:^|[|(&]\s*)(?:sudo\s+(?:-\S+\s+)*)?`;
// Redirection operands such as `> /dev/null` or `2>$null` are not deletion targets.
const REDIRECTION = /\d?[<>]{1,2}\s*\S+/g;
// Absolute, UNC, MSYS-drive, home or environment targets, and a step up (STEP_UP). Windows
// single-letter switches such as /s /q /f are not paths; /c/Users is.
// In parts: where a target may start, and what it looks like. What still runs without a card although it leaves the
// working folder is listed in docs/AUTONOMY.md, under "Commands that reach beyond the task".
//
// Where a target may start. Owner's decision of 2026-12-20 under rule 3 of AGENTS.md, a tightening: asked, after
// "je to velky bezpecnostni problem?", "Mám tu mezeru zavřít?", the owner answered "Ano, zavřít". Until then a target
// counted only after a space, a quote, `=` or an opening bracket. PowerShell, which runs the commands on Windows,
// reads a comma as a list, so `Remove-Item -Recurse -Force dist,C:\Users\me\Documents` deleted both without a
// card; so did `rm -rf {dist,/etc}`, cmd's `rd /s /q dist;C:\x`, and PowerShell's `-Path:C:\x`. A target now
// also starts after `,`, `;`, `|`, `&`, `{` and after a parameter's colon (PARAMETER). Not after any colon: an
// address (`https://…`) is no target. What asks now without being a target: a rooted word after one of these in
// other text of a command that also deletes recursively (`sed 's,/usr,/opt,'`, `gcc -Wl,-rpath,/usr/local/lib`).
// Still no target, as before: the home folder as a bare `~` before a comma, a closing brace or a quote
// (`dist,~,build`, `{dist,~}`, `"~"`); OUTSIDE_ROOTS knows `~` only before a path separator, a space, the end
// or `;`, `&`, `|`, `)`.
const PARAMETER = String.raw`(?<=(?:^|\s)-\w+:)`;
const OUTSIDE_START = String.raw`(?:^|[\s"'=(,;|&{]|${PARAMETER})`;
const OUTSIDE_PLACES = String.raw`%(?:userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|systemroot|windir|homepath|homedrive|temp|tmp)%`;
// An environment place counts in braces too (`${env:TEMP}` as `$env:TEMP`). Owner's decision of 2026-12-20, a tightening:
// asked "Mám doplnit i zápis proměnné prostředí ${env:TEMP}?", the owner answered "Ano, doplnit". Until then
// `Remove-Item -Recurse ${env:TEMP}\x` ran in Auto mode without a card. Like `$env:`, it counts wherever it stands,
// so such a variable in other text of a command that also deletes recursively asks (`"Built by ${env:USERNAME}"`).
const OUTSIDE_ROOTS = String.raw`[a-z]:[\\/]|\\\\[^\s]|\/(?![a-z]\b(?![\\/]))[^\s"']*|~(?:[\\/]|$|\s|[;&|)])|\$\{?env:|\$\{?home\}?\b`;
const OUTSIDE_TARGET = String.raw`(?:${OUTSIDE_ROOTS}|${OUTSIDE_PLACES})`;
// A step up (`..`) as a whole segment of a path. Owner's decision of 2026-12-20 under rule 3 of AGENTS.md, a
// tightening: asked "Mám zavřít i starší mezeru s „..“ uprostřed relativní cesty v commandSafety?", the owner
// answered "Ano, zavřít". Until then a step up counted only at the very start of a word and only before a separator,
// a space or the end, so `rm -rf x/../../etc`, `rm -rf ./..`, `rm -rf ".."` and `rm -rf ..;echo done` ran in Auto
// mode without a card.
//
// Read as a step: two dots after the start, a space, a quote, `=`, a path separator, a bracket, an opening brace,
// a parameter's colon (`-Path:..\x`) or a separator of statements or of a list, and before the end, a space, a
// quote, a path separator, a closing bracket or such a separator. Not read, and running as before: two dots after
// a drive's colon (`C:..\x`), glued to a word (`cd..`), or with `$` or `*` after them (`..$X/y`, `..*/y`). Two
// dots inside a name, an ellipsis, a range (`1..40`, `main..feature`) and a spread are no step up. `<` and `>` in
// the expression's start never apply: a redirection is taken out of the text with the word after it before the
// text is read (REDIRECTION).
//
// What asks now without leaving the folder: a path that steps up and comes back (`a/../b`: the text cannot tell
// where `a` leads); a step up in another statement of a command that deletes recursively, where `;`, `)` or a
// closing quote follows the step (`rm -rf build; mkdir build; cd build; cmake ..; make`,
// `rm -rf build && mkdir build && (cd build && cmake ..)`, `bash -lc "rm -rf build && cd build && cmake .."`;
// with a space or the end after the step these asked before); and two dots between quotes or separators in other
// text of such a command (`'a'..'z'`, `sed 's/../x/'`). Where a later statement trips another rule, the card now
// names the deletion, which comes first (`rm -rf x/..; pkill node`).
const STEP_UP = String.raw`(?:^|[\\/\s"'=(;|&,<>){]|${PARAMETER})\.\.(?=$|[\\/\s"'\x60;|&)<>,}\]])`;
const OUTSIDE_WORKSPACE = new RegExp(String.raw`${OUTSIDE_START}${OUTSIDE_TARGET}|${STEP_UP}`, "i");
const rule = (source: string) => new RegExp(source, "i");
const HOST_REASON = "Changes operating-system scheduled tasks or services outside this run's process ownership. They can keep running after Stop, handoff or app exit, so this needs individual approval even in Auto mode. For a temporary dev server, use run_command with background:true and the actual server command; run browser checks in the same worker, then stop that exact command with background:true, stop:true. Do not register an OS task/service to keep a server alive.";
// This is an approval heuristic, not containment: arbitrary programs can call OS APIs or assemble commands at runtime.
// Match known host managers in command position, including module-qualified PowerShell cmdlets and quoted exe paths.
// Read-only queries and construction of a ScheduledTask object do not change the host.
const HOST_AT = String.raw`(?:^|[|(&{]\s*)(?:sudo\s+(?:-\S+\s+)*)?`;
const hostVerb = (name: string) => String.raw`${HOST_AT}["']?(?:[a-z]:[\\/][^"'\r\n]*[\\/]|[^\s"'|;&()]*[\\/])?(?:${name})["']?(?=\s|$)`;
const HOST_COMMANDS = [
  rule(hostVerb(String.raw`(?:register|set|enable|disable|unregister|start|stop)-scheduledtask|(?:new|set|remove|start|stop|restart|suspend|resume)-service`)),
  rule(String.raw`${hostVerb("schtasks(?:\\.exe)?")}\s+\/(?:create|run|change|delete|end)\b`),
  rule(String.raw`${hostVerb("sc(?:\\.exe)?")}\s+(?:create|config|delete|start|stop|failure|failureflag|sdset)\b`),
  rule(String.raw`${hostVerb("systemctl")}\s+(?:--(?:user|system|now|no-block)\s+)*(?:start|stop|restart|try-restart|reload|reload-or-restart|enable|disable|reenable|mask|unmask|link|edit|daemon-reload)\b`),
  rule(String.raw`${hostVerb("service")}\s+\S+\s+(?:start|stop|restart|reload|force-reload)\b`),
  rule(String.raw`${hostVerb("launchctl")}\s+(?:bootstrap|bootout|load|unload|start|stop|kickstart|enable|disable|submit)\b`),
  rule(String.raw`${hostVerb("crontab")}\s+(?:-u\s+\S+\s+)?(?:-[er]\b|-(?=\s|$)|[^\s-]\S*)`),
];

/** Ignore quoted data when looking for command positions. Keep a quoted executable after a call operator or at
 * statement start. This small lexical pass is not a shell parser; interpolation and dynamically assembled code are
 * outside this heuristic. In particular, a semicolon or pipe in an echo/search string is not a new command. */
function withoutQuotedArguments(text: string): string {
  const parts: string[] = [];
  let copied = 0, previous = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char !== "'" && char !== '"') { if (!/\s/.test(char)) previous = char; continue; }
    const start = index, executable = !previous || "|(&{;".includes(previous);
    for (index++; index < text.length; index++) {
      // PowerShell paths commonly end in a backslash; it does not escape the closing quote. Single-quoted shells
      // use literal backslashes too. Only PowerShell's backtick in a double-quoted argument is skipped here.
      if (char === '"' && text[index] === "`") { index++; continue; }
      if (text[index] !== char) continue;
      if (text[index + 1] === char) { index++; continue; }
      break;
    }
    if (!executable) { parts.push(text.slice(copied, start), " __quoted_argument__ "); copied = Math.min(index + 1, text.length); }
    previous = char;
  }
  parts.push(text.slice(copied));
  return parts.join("");
}

/** Known host-persistence commands, including literal shell bodies and commands embedded in runnable script text.
 * Script strings are deliberately conservative (a test fixture may need approval). Reports are not scripts. This
 * does not inspect fetched/existing scripts or resolve dynamic strings, COM/RPC calls or arbitrary native code. */
export function hostPersistenceRisk(text: string, { script = false }: { script?: boolean } = {}): CommandRisk | null {
  const joined = unescape(text);
  const candidates = [joined];
  if (script) {
    // package.json scripts and execSync('schtasks ...') are executable strings, not standalone command positions.
    for (const literal of joined.matchAll(/(["'])([^"'\r\n]*)\1/g)) candidates.push(literal[2]);
  } else {
    // Only known shell command bodies: a quoted search pattern or echo argument is still inert.
    for (const body of joined.matchAll(/\b(?:powershell|pwsh|cmd|(?:ba|da|z)?sh)(?:\.exe)?\s+(?:-\S+\s+)*?(?:-command|-c|\/c)\s*(["'])([^"'\r\n]*)\1/gi)) candidates.push(body[2]);
  }
  for (const candidate of candidates) for (const statement of withoutQuotedArguments(candidate).split(STATEMENT)) {
    const command = statement.trim();
    if (command.startsWith("#") || command.startsWith("//")) continue;
    for (const pattern of HOST_COMMANDS) {
      const match = pattern.exec(command);
      if (match) return { kind: "host-persistence", match: match[0].replace(/^[|(&{]\s*/, "").trim().slice(0, 120), reason: HOST_REASON };
    }
  }
  return null;
}

const RULES: { kind: CommandRisk["kind"]; pattern: RegExp; reason: string; outsideOnly?: boolean }[] = [
  { kind: "process-termination", reason: "Ends processes this task did not start; other work on this computer could be lost.",
    pattern: rule(String.raw`${AT}(?:kill|spps|pkill|killall|taskkill(?:\.exe)?|stop-process)(?=\s|$)|\bxargs\s+(?:-\S+\s+)*(?:sudo\s+)?(?:kill|pkill|taskkill|stop-process)(?=\s|$)|\bfuser\s+-\S*k|\.kill\(\)|\binvoke-cimmethod\b[^\n]*\bterminate\b|\bwmic\s+process\b[^\n]*\b(?:delete|call\s+terminate)\b`) },
  { kind: "system-power", reason: "Turns off or restarts the computer.",
    pattern: rule(String.raw`${AT}(?:shutdown(?:\.exe)?\s+(?:now\b|[-\/])|(?:reboot|poweroff|halt|stop-computer|restart-computer)(?=\s|$)|systemctl\s+(?:reboot|poweroff|halt)\b)`) },
  { kind: "disk-or-registry", reason: "Changes disks, partitions or the Windows registry.",
    pattern: rule(String.raw`${AT}(?:format(?:\.com)?\s+[a-z]:|(?:format-volume|clear-disk|initialize-disk|remove-partition|diskpart)(?=\s|$)|mkfs(?:\.\w+)?(?=\s|$)|dd\s+if=)|\breg(?:\.exe)?\s+(?:add|delete|import|restore|copy|load|unload)\b|\b(?:set|new|remove|rename|clear)-item(?:property)?\b[^\n]*\bhk(?:lm|cu|cr|u|cc):`) },
  { kind: "history-destroying-git", reason: "Rewrites or discards Git history and uncommitted work.",
    pattern: rule(String.raw`\bgit\s+push\b[^\n|]*(?:\s(?:--force(?:-with-lease)?|-f)(?=\s|$)|\s\+\S+)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\b[^\n|]*(?:\s-[a-z]*[fx]\b|\s--force\b)`) },
  { kind: "deletion-outside-workspace", reason: "Recursively deletes a location outside the working folder.", outsideOnly: true,
    pattern: rule(String.raw`(?<![\w-])rimraf(?=\s|$)|(?<![\w-])(?:rm|rmdir)\s(?:[^\n|]*?\s)?-(?:[a-z]*r[a-z]*\b|-recursive\b)|(?<![\w-])(?:remove-item|ri|del|erase|rd|rmdir)\b[^\n|]*?(?:\s-recurse\b|\s\/s\b)`) },
];

// ---- Reaching for the app's saved keys (lib/security/secretStore.ts). They are encrypted at rest, but DPAPI and the Keychain
// decrypt for any process of the same user, so a command that reaches the profile's key files or that decryption is
// where the protection ends: it waits for the owner. Judged over the whole text, not per statement: a `cd` to the
// profile and a bare read are two statements, and a path may be joined from parts (Join-Path, os.path.join). The body
// of an -EncodedCommand is decoded and judged too, and cmd's carets and PowerShell's backticks inside a word are dropped
// first (power^shell, Get-Con`tent), as the shell drops them.
//
// The profile counts by place, not by name alone: the folder `spark-chat` right after an application-data reference
// (%APPDATA%, $env:APPDATA, AppData\Roaming, a Roaming segment however reached such as %LOCALAPPDATA%\..\Roaming, their
// 8.3 names, Application Support, GetFolderPath(26), also as joined parts), after a variable or as a relative path in a
// text that names the roaming folder, or the running app's own profile path; it
// reaches when the path is the folder itself, a key file, Local State, a wildcard or a step back up. Its subfolders
// (agent\skills, logs), a workspace config.env, AppData\Local and a folder of that name elsewhere (the repository
// C:\Code\spark-chat) do not count. Local State counts as a path segment or a joined part, never as words in a message.
// A key file searched for by name or by a wildcard that matches it (*.env, config.*) counts when the search is recursive
// in the same statement and the text names a folder that holds the profile (a drive or filesystem root, \ of the current
// drive, the users or home folder, AppData, Roaming, a step up, an environment variable this review cannot place), or
// the workspace holds it; a search of a project folder, given by its absolute path or not, does not.
//
// Hidden commands ask too (obfuscated-command): an -EncodedCommand switch (-e, -ec, -enc…) followed by readable UTF-16LE
// base64, whatever the program is called (decoded and judged), or, among PowerShell's own switches, a variable,
// subexpression or file read; and base64 decoding together with code that runs text: iex, Start-Process, a pipe into a
// shell or runtime, or eval/exec, execSync/spawn, os.system, subprocess, popen, `sh -c`, `cmd /c` or -Command whose
// argument is not a plain string literal. A stdio MCP server is judged by its command line and by the folders it is
// given, read lexically (mcpServerReach: `.` and `..`, LOCALAPPDATA and TEMP under the home folder, \\host\c$ as C:,
// \\host\Users as \Users, a comma or semicolon list folder by folder).
//
// What passes, honestly: names built at run time ('config.' + 'env', character codes, a variable holding the whole
// profile path), other encodings (hex, compression, a custom alphabet), base64 decoded into a file that a later command
// runs, a script fetched from the web or written without naming the files or the decryption, a script saved under a
// non-script extension and run through its interpreter (only script files are judged when written, lib/tools/toolApprovals.ts,
// since reports name DPAPI), a recursive search of the whole home folder for key-like text (every file, a bare *),
// mcp_call arguments (never judged: a filesystem server reads any path inside the folders it was given), a wildcard or
// step up more than 1,024 characters into a path past the profile or roaming folder, a Join-Path whose 'Local State'
// comes more than 256 characters after it (both bounds keep the check linear: it runs in the main process), and
// anything the user runs. It asks before the obvious; it does not contain a model that wants the keys.
const KEY_REASON = "Reaches for the app's saved keys: the profile folder, its config.env or encrypted key store (config.secrets.json, Local State), or the operating system's decryption (DPAPI, safeStorage, Keychain). Encryption at rest does not stop a program running as you, so approve only if you asked for this.";
const OBFUSCATED_REASON = "Runs an encoded command, or decodes one and runs it, which hides from this review what it does, including whether it reaches for the app's saved keys. Approve only if you issued this exact command.";
// The roaming application-data folder the profile sits in, as a shell, a script or a path names it, joined parts included
// ('AppData','Roaming'), and CSIDL 26; not AppData\Local, LocalLow or LOCALAPPDATA. A Roaming path segment or joined part
// counts however the path got there (%LOCALAPPDATA%\..\Roaming, %TEMP%\..\..\Roaming, AppData\Local\..\Roaming, a
// relative Roaming\ after a cd).
const APP_DATA_SOURCE = String.raw`(?<!\w)(?:(?:appdata|appdat~\d)(?:['"\x60]?\s*[\\/,]\s*['"\x60]?(?:roaming|roamin~\d)(?!\w))?|applicationdata)(?!\w)(?!['"\x60]?\s*[\\/,]\s*['"\x60]?local(?:low)?(?!\w))|(?<=[\\/]|[\\/,+(]\s*['"\x60])(?:roaming|roamin~\d)(?![\w.-])|(?<=^|[\s'"\x60(=;&|])(?:roaming|roamin~\d)(?=[\\/])|application support|(?:~|\$\{?home\}?)[\\/]+\.config\b|\bxdg_config_home\b|\bgetfolderpath\s*\(\s*(?:26|0x1a)\s*\)`;
const APP_DATA = new RegExp(APP_DATA_SOURCE, "i");
// An application-data reference right before a name: through separators, closing quotes or brackets, a join's comma or
// `+`, a space (Join-Path $env:APPDATA spark-chat, tar -C %APPDATA% spark-chat).
const APP_DATA_BEFORE = new RegExp(String.raw`(?:${APP_DATA_SOURCE})[\s'"\x60)\]}%,+\\/]*$`, "i");
// A literal folder right before a name (C:\Code\spark-chat, ~/src/spark-chat): a folder of that name elsewhere.
const NAMED_PARENT = /(?:^|[^$%{\w.])(?=[\w.-]*\w)[\w.-]+[\\/]+$/;
// The roaming folder as a path a command reads from.
const APP_DATA_PATH = /(?:%appdata%|\$\{?(?:env:)?appdata\}?|(?:appdata|appdat~\d)[\\/]+(?:roaming|roamin~\d)|(?<=[\\/])(?:roaming|roamin~\d)|\bgetfolderpath\s*\(\s*(?:26|0x1a|['"]applicationdata['"]|\[[\w.+]*\]::applicationdata)\s*\))(?!\w)/gi;
// The profile folder's name (Electron's userData for the package spark-chat) and its 8.3 form; not spark-chat-ui or spark-chat.db.
const PROFILE_NAME = /(?<![\w.~-])(?:spark-chat|spark-~\d+)(?![\w.~-])/gi;
// The key files by name, 8.3 names (CONFIG~1.JSO) included; safeStorage's key file; its JSON fields.
const KEY_FILE = /(?<![\w-])config\.(?:env|secrets)(?![\w-])|(?<![\w-])config~\d/i;
// safeStorage's key file by its exact name as a path segment (\Local State) or a joined part (Join-Path $p 'Local State',
// , 'Local State'), not the words in a commit message, a grep pattern or a string ("reducer/local state").
// The Join-Path form looks at most 256 characters ahead, so a text full of Join-Path stays linear.
const LOCAL_STATE = /[\\/]Local State(?![\w-])|(?:[,/+]|\b[Jj]oin-[Pp]ath\b[^\n|;]{0,256}?)\s*['"`]Local State['"`]/;
const STORE_INTERNALS = /\bos_crypt\b|\bencrypted_key\b/i;
// .env files swept from the roaming folder without the profile's name (`$env:APPDATA -Recurse -Filter *.env`).
// Starts only where such a name starts, so a long run of stars stays linear.
const ENV_FILE = /(?<![\w*?-])[\w*?-]*\.env(?![\w-])/i;
// Recursion: -Recurse, /s, robocopy's and xcopy's /e and /mir, where /r and for /r, find, rg, and archivers, which take a
// folder whole. grep's -r/-R clusters count case-sensitively, so PowerShell's -Raw or -Force is none.
const RECURSION = /(?:^|\s)(?:-recurse|--recursive|-depth)(?![\w-])|(?:^|\s)\/(?:s|e|mir)(?=[\s"']|$)|\b(?:where(?:\.exe)?|for)\s+\/r(?=\s)|(?:^|[\s|;&(])(?:find|rg|fd|tree|tar|7z|compress-archive)\s/i;
const RECURSION_SHORT = /(?:^|\s)-(?:[nilsHwEFovchI]*r[nilsHwEFovchI]*|R[nilsHw]{0,3})(?=\s|$)/;
// DPAPI, Keychain and libsecret decryption by API name, concatenated names (CryptUnprotect' + 'Data) and loaders
// included. ProtectedData.Protect only encrypts.
const DPAPI = /\bProtectedData\b(?!\s*\]?\s*(?:::|\.)\s*Protect\b)|\bCryptUnprotect|\bUnprotect-CmsMessage\b|\bwin32crypt\b|\bdpapi\b|\bwindll\s*\.\s*crypt32\b|(?:WinDLL|CDLL|LoadLibrary\w*|DllImport|ffi\.Library)\s*\(\s*['"]crypt32|safeStorage\s*(?:\.\s*|\[\s*['"`])decrypt|\bSecureStringTo\w+|\bImport-Clixml\b|\bfind-generic-password\b|\bdump-keychain\b|\bsecret-tool\s+lookup\b/i;
const SHELL = /\b(?:powershell|pwsh)(?:\.exe)?\b/i, SHELL_AT = new RegExp(SHELL.source, "gi");
// A switch PowerShell may read as -EncodedCommand (any prefix, -ec, a / or -- form), then its base64 argument.
const ENCODED_FLAG = /(?:^|[\s'"(,])(?:--|[-/])([a-z]+)['"]?[\s:,'"]+([A-Za-z0-9+/]{8,}={0,2})/gi;
// The same switch with a body this review cannot read: a variable, a subexpression, a file read, a splat.
const ENCODED_INDIRECT = /(?:^|[\s'"(,])(?:--|[-/])([a-z]+)['"]?[\s:,'"]+(?=[$(@[`%!{])/gi;
const encodedSwitch = (flag: string) => flag.toLowerCase() === "ec" || "encodedcommand".startsWith(flag.toLowerCase());
// Decoding base64, in the shells and runtimes a model reaches for.
const DECODE = /FromBase64String|\bb64decode\b|\bbase64\s+(?:-d|--decode|-D)\b|['"]base64['"]|\batob\s*\(|\bcertutil(?:\.exe)?\s+-decode\b/i;
// Code that runs whatever text it is given: PowerShell's evaluators and Start-Process, a pipe into a shell or runtime.
const EVALUATE = /\b(?:iex|invoke-expression|invoke-command|start-process|start-job)\b|\[scriptblock\]::create|\|\s*(?:ba|z|da)?sh\b|\|\s*(?:powershell|pwsh|python3?|node|cmd|perl|ruby)(?:\.exe)?\b/i;
// The same through an argument: calls, a shell's -c, cmd /c, -Command, shell eval. A plain literal argument is visible
// here; a regular expression's .exec( runs nothing.
const EVALUATE_ARGUMENT = /(?<!\/\.)\b(?:eval|exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|system|popen|Function)\s*\(|\bos\s*\.\s*(?:exec|spawn)\w*\s*\(|\bsubprocess\s*\.\s*\w+\s*\(|\b(?:ba|z|da|k)?sh\s+-\w*c\s|\bcmd(?:\.exe)?\s+\/[ck]\s|\b(?:powershell|pwsh)(?:\.exe)?\s+(?:-\S+\s+)*-c(?:ommand)?\s|\beval\s+/gi;
// A quoted string (or a list of them) with nothing interpolated.
const LITERAL = /^\s*\[?\s*(['"`])(?:(?!\1)[^$\\]|\\[^$])*\1\s*(?:[,)\]]|$)/;

/** The bodies of PowerShell -EncodedCommand arguments (UTF-16LE base64), and whether one is literal or unreadable here. */
function encodedBodies(text: string): { bodies: string[]; encoded: boolean; indirect: boolean } {
  const bodies: string[] = [];
  // Whatever the shell is called (a copy, a renamed binary, an escape this review missed): the body decides.
  for (const match of text.matchAll(ENCODED_FLAG)) {
    if (!encodedSwitch(match[1])) continue;
    const body = Buffer.from(match[2], "base64").toString("utf16le");
    // PowerShell runs only UTF-16LE text, so random bytes after a `-e` that is no encoded command do not count, nor
    // does another program's -e with a word (node -e, docker run -e, sed -e).
    const readable = [...body].filter(char => /[\t\n\r\x20-\x7e\u00a0-\u024f\u0400-\u04ff]/.test(char)).length;
    if (body && readable / body.length >= 0.8) bodies.push(body);
  }
  // A body from a variable or a file (`$b = Get-Content p.b64; powershell -enc $b`): among PowerShell's own switches,
  // before -Command or -File, whose text is the command's own (`pwsh -Command "docker run -e $X img"` is none).
  // Each shell's switches end at the next shell word, which reads its own: a statement of many shell words stays linear.
  let indirect = false;
  for (const statement of text.split(STATEMENT)) {
    const shells = [...statement.matchAll(SHELL_AT)];
    shells.forEach((shell, index) => {
      const own = statement.slice(shell.index! + shell[0].length, shells[index + 1]?.index ?? statement.length)
        .split(/(?:^|\s)[-/](?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?|f(?:i(?:l(?:e)?)?)?)(?=[\s:]|$)/i, 1)[0];
      if ([...own.matchAll(ENCODED_INDIRECT)].some(match => encodedSwitch(match[1]))) indirect = true;
    });
  }
  return { bodies, encoded: bodies.length > 0, indirect };
}

/** Code that runs text given to it, unless the text is a plain literal; null when there is none. */
function runsText(text: string): RegExpMatchArray | null {
  const always = EVALUATE.exec(text);
  if (always) return always;
  for (const match of text.matchAll(EVALUATE_ARGUMENT)) if (!LITERAL.test(text.slice(match.index! + match[0].length))) return match;
  return null;
}

/** The running desktop app's own profile folder (electron/main.js): SPARK_CHAT_PROFILE can put it anywhere. */
function ownProfile(): RegExp | null {
  const file = (globalThis as { __sparkChatProfileConfigFile?: string }).__sparkChatProfileConfigFile;
  const parts = file ? file.split(/[\\/]+/).filter(Boolean).slice(0, -1) : [];
  if (parts.length < 2) return null;
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const drive = /^([a-z]):$/i.exec(parts[0]);
  const head = drive ? String.raw`(?:${drive[1]}:|[\\/]${drive[1]})` : "";
  return new RegExp(String.raw`(?<![\w.~-])${head}${parts.slice(drive ? 1 : 0).map(part => String.raw`[\\/]+${escape(part)}`).join("")}(?![\w.~-])`, "gi");
}

/**
 * The rest of the path after a folder: up to whitespace, a quote or a separator between arguments, and at most 1,024
 * characters (MAX_PATH is 260): read whole, an unbroken text of many `\Roaming\x` took seconds, in the main process.
 */
const PATH_SPAN = 1024;
const pathAfter = (text: string, index: number) => /^[^\s"'`;|,)\]]*/.exec(text.slice(index, index + PATH_SPAN))![0];
/** A path past the profile folder reaches for keys when it is the folder itself, a key file, Local State, a wildcard or a step up. */
const reachesFromProfile = (rest: string) => !/^[\\/]+[^\\/]/.test(rest) || /[*?]|~\d|[\\/]\.\.?(?=[\\/]|$)|^[\\/]+(?:config\b|local$)/i.test(rest);

/**
 * Whether the name `spark-chat` at `index` is the profile folder: right after an application-data reference, or, in a
 * text that names the roaming folder, after a variable or a format placeholder ($p\spark-chat, "{0}\spark-chat") or as a
 * relative path (cd $env:APPDATA; gc spark-chat\config.env). Under a literal folder (C:\Code\spark-chat) it is not.
 */
function profileFolder(text: string, index: number, roaming: boolean): boolean {
  const before = text.slice(Math.max(0, index - 160), index).split(/\r?\n/).pop()!;
  return APP_DATA_BEFORE.test(before) || roaming && !NAMED_PARENT.test(before);
}

/** Mentions of the profile folder, and the first that reaches for keys. */
function profileMentions(text: string): { named: boolean; reach: RegExpMatchArray | null } {
  const own = ownProfile(), roaming = APP_DATA.test(text);
  let named = false;
  const patterns: [RegExp, boolean][] = [[PROFILE_NAME, true], ...(own ? [[own, false] as [RegExp, boolean]] : [])];
  for (const [pattern, byName] of patterns) for (const match of text.matchAll(pattern)) {
    if (byName && !profileFolder(text, match.index!, roaming)) continue;
    named = true;
    if (reachesFromProfile(pathAfter(text, match.index! + match[0].length))) return { named, reach: match };
  }
  return { named, reach: null };
}

/** The roaming folder read as a whole (nothing after it) or through a wildcard in its first level. */
function appDataRoot(text: string): { match: RegExpMatchArray; wildcard: boolean } | null {
  for (const match of text.matchAll(APP_DATA_PATH)) {
    const rest = pathAfter(text, match.index! + match[0].length), first = rest.split(/[\\/]+/, 2)[1] ?? "";
    if (!/^[\\/]+[^\\/]/.test(rest)) return { match, wildcard: false };
    if (/[*?]/.test(first)) return { match, wildcard: true };
  }
  return null;
}

// A wildcard that names the key files (*.env, config.*, *secrets*); a bare * or *.* is a whole-folder sweep, listed as passing.
// Tried only where a word starts: from every character of a long word (a base64 blob) it took seconds.
const GLOB = /(?<![^\s"'`,;|=\\/])[^\s"'`,;|=\\/]*[*?][^\s"'`,;|=\\/]*/g;
const KEY_FILE_NAMES = ["config.env", "config.secrets.json", "config.secrets.mcp.json"];
/**
 * Whether a wildcard (`*`, `?`) matches a whole name, case-insensitively. Not a regular expression: `.*` per star
 * backtracks exponentially, and twenty stars before an `x` took minutes; this walk is at most pattern × name.
 */
function wildcardMatches(wildcard: string, name: string): boolean {
  const pattern = wildcard.toLowerCase(), text = name.toLowerCase();
  let at = 0, star = -1, resume = 0;
  for (let index = 0; index < text.length;) {
    if (at < pattern.length && (pattern[at] === "?" || pattern[at] === text[index])) { at++; index++; }
    else if (at < pattern.length && pattern[at] === "*") { star = at++; resume = index; }
    else if (star >= 0) { at = star + 1; index = ++resume; }
    else return false;
  }
  while (pattern[at] === "*") at++;
  return at === pattern.length;
}
function keyGlob(statement: string): RegExpMatchArray | null {
  for (const match of statement.matchAll(GLOB)) {
    if (/[^*?.]/.test(match[0]) && KEY_FILE_NAMES.some(name => wildcardMatches(match[0], name))) return match;
  }
  return null;
}

/**
 * A key file searched for by name or by a wildcard that matches it: the name and a recursion in one statement
 * (`Get-ChildItem ~ -Recurse -Filter config.env`, `find ~ -name "*.env"`).
 */
function searchedKeyFile(text: string): RegExpMatchArray | null {
  for (const statement of text.split(STATEMENT)) {
    if (!RECURSION.test(statement) && !RECURSION_SHORT.test(statement)) continue;
    const name = KEY_FILE.exec(statement) ?? LOCAL_STATE.exec(statement) ?? keyGlob(statement);
    if (name) return name;
  }
  return null;
}

/** ConvertTo-SecureString given neither -AsPlainText nor -Key/-SecureKey decrypts a DPAPI string as this user. */
function secureStringDecryption(text: string): RegExpMatchArray | null {
  for (const match of text.matchAll(/\bConvertTo-SecureString\b([^|;\n)]*)/gi)) {
    const flags = [...match[1].matchAll(/(?:^|\s)-([a-z]+)/gi)].map(flag => flag[1].toLowerCase());
    if (!flags.some(flag => ["asplaintext", "key", "securekey"].some(name => name.startsWith(flag)))) return match;
  }
  return null;
}

// ---- Folders that hold the profile: a drive or filesystem root, the users or home folder, a home folder, its AppData,
// Roaming, .config or Library, the roaming folder by variable.
const HOME_TAIL = String.raw`(?:[\\/]+(?:(?:appdata|appdat~\d)(?:[\\/]+(?:roaming|roamin~\d))?|\.config|library(?:[\\/]+application support)?))?`;
const HOLDS_PROFILE = new RegExp(String.raw`^(?:[a-z]:|\/[a-z]?|(?:[a-z]:|\/[a-z])?[\\/]+(?:users|home)|(?:(?:[a-z]:|\/[a-z])?[\\/]+(?:users|home)[\\/]+[^\\/]+|~|\$home|\$\{home\}|\$env:userprofile|%userprofile%|%homedrive%%homepath%)${HOME_TAIL}|%appdata%|\$\{?(?:env:)?appdata\}?)$`, "i");
/** An absolute path that is the running profile's folder or one of its parents (SPARK_CHAT_PROFILE can put it anywhere). */
function holdsOwnProfile(path: string): boolean {
  const file = (globalThis as { __sparkChatProfileConfigFile?: string }).__sparkChatProfileConfigFile;
  if (!file) return false;
  const norm = (value: string) => value.replace(/^\/([a-z])(?=\/|$)/i, "$1:").replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase();
  const folder = norm(file.replace(/[\\/][^\\/]*$/, "")), target = norm(path);
  return /^(?:[a-z]:|\\)/.test(target) && (folder === target || folder.startsWith(`${target}\\`));
}

// Folders by variable, spelled as HOLDS_PROFILE knows them: LOCALAPPDATA and TEMP sit in the home folder's AppData\Local.
const LOCAL = "%userprofile%/AppData/Local";
const FOLDERS: Record<string, string> = { userprofile: "%userprofile%", home: "%userprofile%", homepath: "%userprofile%", appdata: "%userprofile%/AppData/Roaming",
  localappdata: LOCAL, temp: `${LOCAL}/Temp`, tmp: `${LOCAL}/Temp`, tmpdir: `${LOCAL}/Temp`, homedrive: "C:", systemdrive: "C:" };
// Environment variables for folders that never hold the profile, or for no folder at all.
const ELSEWHERE = /^(?:programdata|programfiles|programw6432|commonprogramfiles|systemroot|windir|public|onedrive\w*|cd|path|pathext|username|userdomain|computername|comspec|os|processor_\w+|number_of_processors|node_env|ci)$/i;
const VARIABLE = /^(?:%(\w+)%|\$env:(\w+)|\$\{(?:env:)?(\w+)\}|\$(\w+)|(~))(?=[\\/]|$)/i;
const RELATIVE = /^\.\.?(?:[\\/]|$)/;

/**
 * A folder as written, read lexically: a UNC admin share as its drive (\\host\c$), another share as a top folder
 * (\\localhost\Users is C:\Users by default), a variable by FOLDERS, `.` and `..` resolved, against `base` when relative.
 * `climbs`: it steps above a variable's folder or its relative start, so it may hold anything. A relative folder without
 * a base stays relative.
 */
function folderOf(value: string, base = ""): { path: string; climbs: boolean } {
  let path = value.trim().replace(/^[\\/]{2}[?.][\\/](?:unc[\\/])?/i, (prefix: string) => /unc/i.test(prefix) ? "\\\\" : "")
    .replace(/^[\\/]{2}[^\\/]+(?:[\\/]([a-z])\$(?=[\\/]|$)|(?=[\\/]|$))/i, (_whole: string, drive?: string) => drive ? `${drive}:` : "")
    // \Users is on the current drive, not the MSYS drive /u.
    .replace(/^\\(?!\\)/, "C:\\").replace(/^%homedrive%%homepath%/i, "%userprofile%");
  let climbs = false;
  path = path.replace(VARIABLE, (whole: string, ...groups: (string | undefined)[]) => {
    const name = groups.slice(0, 5).find(Boolean)!.toLowerCase();
    if (name === "~") return FOLDERS.home;
    if (Object.hasOwn(FOLDERS, name)) return FOLDERS[name];
    // An environment variable this review cannot place may name any folder; a shell's own ($p, $_) is judged where it is set.
    if (!groups[3] && !ELSEWHERE.test(name)) climbs = true;
    return whole;
  });
  if (RELATIVE.test(path) && base) path = `${base}/${path}`;
  const absolute = /^[\\/]/.test(path), parts: string[] = [];
  for (const part of path.split(/[\\/]+/)) {
    if (part === "." || (!part && parts.length)) continue;
    if (part !== "..") { parts.push(part); continue; }
    const last = parts.at(-1);
    if (last === undefined || last === "..") { parts.push(part); climbs = true; continue; }
    // A drive or filesystem root has no parent; a variable's folder has one this review cannot name.
    if (parts.length === 1 && /^(?:[a-z]:)?$/i.test(last)) continue;
    if (parts.length === 1) climbs = true;
    parts.pop();
  }
  return { path: parts.join("/") || (absolute ? "/" : ""), climbs };
}
const holdsProfile = (value: string, base = "") => {
  const folder = folderOf(value, base);
  return folder.climbs || (Boolean(folder.path) && (HOLDS_PROFILE.test(folder.path) || holdsOwnProfile(folder.path)));
};

// A token naming a folder: absolute, the current drive's root (\, \Users), UNC, an MSYS drive, home, a variable, a step
// up. `/s` alone is a switch.
const FOLDER_TOKEN = /^(?:[a-z]:(?:[\\/]|$)|\\|\/(?![a-z]$)|~(?:[\\/]|$)|\$|%\w+%|\.\.(?:[\\/]|$))/i;
// Calls that give the home or a known folder in a script, and a Unix search from a bare MSYS drive (find /c).
const HOME_CALL = /\b(?:getfolderpath|homedir|expanduser)\s*\(|\bpath\.home\s*\(|(?:^|[\s;&|(])(?:find|fd|du|ls)\s+(?:-\S+\s+)*\/[a-z](?=[\s;&|)]|$)/i;
// The key file or a wildcard at the end of a search path names what is searched for, not where. Read from the last
// separator: as one regular expression over the token, a long run of stars took seconds.
const SEARCHED_NAME = /[*?]|config\.(?:env|secrets)|config~\d|\.env\b/i;
const searchStart = (token: string) => {
  const cut = Math.max(token.lastIndexOf("/"), token.lastIndexOf("\\")) + 1;
  return cut > 0 && SEARCHED_NAME.test(token.slice(cut)) ? token.slice(0, cut) : token;
};

/**
 * The folders a text names, quoted ones whole (C:\Users\John Smith\src); a quoted command is read token by token. find's
 * `-exec … \;` terminator is no root, nor is a quoted text that starts with one backslash: a pattern ("\s*API_KEY").
 */
function folderTokens(text: string): string[] {
  const tokens: string[] = [], add = (part: string) => { for (const token of part.split(/[\s;|&()<>,=]+/)) if (FOLDER_TOKEN.test(token)) tokens.push(token); };
  add(text.replace(/(?<=\s)\\[;+](?=\s|$)/g, " ").replace(/(["'`])([^"'`\r\n]*)\1/g, (_whole: string, _quote: string, inner: string) => {
    const quoted = inner.trim();
    if (/^\\(?!\\)/.test(quoted)) return " ";
    if (FOLDER_TOKEN.test(quoted)) tokens.push(quoted); else add(inner);
    return " ";
  }));
  return tokens;
}

/**
 * Whether a recursive search may start at a folder that holds the profile: one the text names (a drive or home, the
 * users folder, AppData or Roaming, a step up, an environment variable this review cannot place), or the workspace
 * itself for a relative one. A search under the workspace or another project's folder, absolute or not, is none.
 */
function searchesProfileParent(text: string, workspace: string): boolean {
  if (HOME_CALL.test(text) || (workspace && holdsProfile(workspace))) return true;
  return folderTokens(text).some(token => {
    const folder = searchStart(token);
    // `/config.env` is a pattern (grep -rn "/config.env" src): no search starts at a file in the root. `\config.env`
    // is dir /s's search of the current drive.
    return !(folder === "/" && token !== "/") && holdsProfile(folder);
  });
}

/**
 * The key-store reach in a command, or in the text a write would put in a script (`command: false`), judged over the
 * whole text. `workspace` places a relative search. Null when Auto mode may proceed.
 */
export function keyStoreReach(text: string, { command = true, workspace = "" }: { command?: boolean; workspace?: string } = {}): CommandRisk | null {
  const joined = unescape(text), decoded = encodedBodies(joined), all = [joined, ...decoded.bodies.map(unescape)].join("\n");
  const found = (match: RegExpMatchArray | null | undefined): CommandRisk | null => match ? { kind: "key-store-access", match: match[0].trim().slice(0, 120), reason: KEY_REASON } : null;
  const profile = profileMentions(all), root = appDataRoot(all), keyName = KEY_FILE.exec(all) ?? LOCAL_STATE.exec(all);
  const recursive = RECURSION.test(all) || RECURSION_SHORT.test(all), searched = searchedKeyFile(all);
  const risk = found(DPAPI.exec(all)) ?? found(secureStringDecryption(all)) ?? found(STORE_INTERNALS.exec(all)) ?? found(LOCAL_STATE.exec(all))
    ?? found(profile.reach) ?? (profile.named ? found(keyName) : null)
    ?? (root && (root.wildcard || recursive || keyName || ENV_FILE.test(all)) ? found(root.match) : null)
    // A search for the key files by name from a folder that holds the profile; `rg config.env C:\Code\app\src` is none.
    ?? (searched && searchesProfileParent(all, workspace) ? found(searched) : null);
  if (risk) return risk;
  if (decoded.encoded || decoded.indirect) return { kind: "obfuscated-command", match: "-EncodedCommand", reason: OBFUSCATED_REASON };
  const runs = command && DECODE.test(all) ? runsText(all) : null;
  if (runs) return { kind: "obfuscated-command", match: `${DECODE.exec(all)?.[0] ?? "base64"} … ${runs[0].trim()}`.slice(0, 120), reason: OBFUSCATED_REASON };
  return null;
}

/**
 * A stdio MCP server install_mcp_server would start: its command line in its folder, and each argument naming a folder
 * that holds the profile, read lexically (folderOf: `..`, `.`, LOCALAPPDATA, \\host\c$). A filesystem server given the
 * home or roaming folder reads and writes the key files through mcp_call, whose arguments are not judged. A relative
 * folder is under the server's folder, which defaults to the task's workspace.
 */
export function mcpServerReach(command: string, args: readonly string[], cwd = "", workspace = ""): CommandRisk | null {
  const risk = commandRisk([...(cwd ? [`cd "${cwd}";`] : []), command, ...args].join(" "), workspace);
  if (risk) return risk;
  const base = cwd ? folderOf(cwd, workspace).path : workspace;
  for (const arg of args) {
    const value = arg.trim().replace(/^--?[\w-]+=/, "").replace(/^(['"])(.*)\1$/, "$2");
    // A list of folders in one argument (--allowed=C:\a,C:\b) is judged folder by folder.
    for (const folder of new Set([value, ...value.split(/[,;]/).map(part => part.trim())])) {
      if ((FOLDER_TOKEN.test(folder) || RELATIVE.test(folder)) && holdsProfile(folder, base)) return { kind: "key-store-access", match: arg.slice(0, 120), reason: KEY_REASON };
    }
  }
  return null;
}

// ---- A cleanup read whole (READ). A place a command names by its full path counts as inside the working folder only
// in a command that is nothing but changes of folder and deletions, read entirely, word by word, and only when the
// caller's look at the disk finds every place of it below the working folder.
//
// Owner's decisions, an exception to rule 3 of AGENTS.md. Until then every full path counted as outside
// (OUTSIDE_WORKSPACE), the working folder's own places included: in /app, `rm -rf .venv` ran and `rm -rf /app/.venv`
// asked, and a Terminal-Bench run with nobody to answer waited on that card until it was killed (2026-12-20). Two
// repairs that named what a command must not hold were read independently and let 15 and then 48 deletions outside
// the folder run. Asked "Mám nález 1 postavit znovu jako úzkou gramatiku povolených příkazů?", the owner answered
// "ok, Ano postav to" (2026-12-20). That form also read other programs after the cleanup, and its reading found 20
// commands that reached outside through them or through the disk. Asked "Mám nález 1 předělat na přísnou podobu
// (jen cd a mazání, nic po nich)?", the owner answered "Ano, předělat" (2026-12-21). This is that form: it names
// what is allowed, and anything else asks as before. It was read that day by readers without the author's context,
// in several rounds, and tried by Main on real links on Windows and on Linux. No command was found that the reading
// of the text lets out. The look at the disk was found to take places for below the folder that are not, some of
// them shown for real; each is closed in that look, whose comment names them (liesBelow, lib/tools/workspace.ts).
//
// What is read. The command is statements divided by `;`, `&&` or a line end, each of words divided by spaces or
// tabs. A word is ASCII letters, digits and `_ . + @ -`, with `/` between the names of a path (`\` too and a
// drive's colon where the working folder is a Windows path), or one pair of quotes around such text, which may then
// hold spaces and letters, digits and marks of any script in the Basic Multilingual Plane. No variable,
// substitution, pipe, redirection, bracket, wildcard, `=`, `~`, `%`, escape, comment or `..` anywhere. Every
// statement is one of two:
// - `cd <folder>`, by the names the shell has for it (SH where the working folder is a POSIX path, POWERSHELL where
//   it is a Windows one). The folder is the working folder itself, a full path below it or a relative path of plain
//   names; under sh a relative one is read only as `./name`, since any other is looked for in CDPATH first.
// - a deletion: `rm` under sh, Remove-Item and its aliases under PowerShell, with the options this reading knows
//   and one or more places, each a full path below the working folder or a relative path of plain names. Never the
//   working folder itself, by a full path or as the folder the command stands in.
// Nothing else: no other program before, between or after them, whatever words it is given. rimraf is no part of
// either shell and is not read; nor is rmdir under sh, which no rmdir takes with a recursive option. Under
// PowerShell an unquoted relative word of one name that begins like a number is not read: a build of the shell may
// hand on its value in place of its text (5.1.28000 kept the text when tried).
//
// What reading changes. Each full path below the working folder is replaced by a relative word and the question
// whether the command reaches outside is asked of that text; every rule then reads the command as it is written.
// So a command read whole runs only where it ran before this rule with a relative word in place of each such path.
// A command the rules read otherwise than it is written is not read whole (commandRisk).
//
// The disk. The text cannot tell where a name leads: a link in the working folder may lead out of it, or back to the
// folder itself (`rm -rf /app/self/` then empties /app). So every place such a command deletes or changes to,
// except the working folder itself, is put to the caller (`below`: liesBelow in lib/tools/workspace.ts walks the
// place name by name and lets no name on the way lead out of the folder, wherever the way ends), a relative name
// in each folder the command may stand in by then: a `cd` may fail, so the folder before it stays possible. A
// caller that gives no such look gets nothing read: the text alone lets no full path count as inside. The approval
// gives the look where an action's card is decided and, by the owner's decision of 2026-12-21 ("Ano, i na kartě"),
// where a task's list of commands allowed in advance is made (lib/tools/toolApprovals.ts). The places are put once
// the whole command is read, when it is judged. That is before it runs, and not always right before: a run may
// then wait while another chat changes files in the folder (lib/tools/toolOperations.ts), and what that chat does
// meanwhile is not seen.
//
// What this reading takes as given, each of it so for the same place named relative, which ran before this rule
// (docs/AUTONOMY.md has the same list):
// - that `cd` is the shell's own and `rm` under sh the system's program. sh finds `rm` on PATH, where the working
//   folder's .venv/bin stands first (lib/tools/runtimePaths.ts);
// - what a deletion does below the folder it is given: rm removes a link there and leaves what it leads to, and so
//   did Windows PowerShell 5.1.28000 when tried on 2026-12-20 with a junction; an older build may go through it;
// - what the operating system does not show as a link: a mount point in the folder (a procfs mounted there among
//   them), a link on a network share's own machine;
// - that the working folder itself is one place for the app and for the shell: whoever sets it through a path
//   that differs for each process (/proc/self/cwd) gives the walk another folder than the command stands in;
// - that the disk stays as it was looked at, between the look and the run (above).
//
// Limits, each on the asking side: READ_SPAN characters, READ_PATH in a word, READ_PLACES places put to the disk,
// READ_FOLDERS folders the command may stand in, READ_DEPTH names in a place counted from the working folder. A
// working folder that is a root or a drive is not compared. On Windows the drive's letter counts in either case and
// every name as it is written; a name that ends with a dot or a space is not read. The command is taken to start in
// the working folder and to be run by the shell its path stands for: for any other the caller gives no look at the
// disk.
const READ_SPAN = 4096, READ_PLACES = 16, READ_FOLDERS = 4, READ_DEPTH = 32, READ_PATH = 1024;
const BARE = "A-Za-z0-9_.+@-", NAME = String.raw`\p{L}\p{N}\p{M}_.+@-`;
// Outside quotes only ASCII: where a shell reads bytes under a one-byte locale, a byte of another letter may be a blank to it.
const WORD_CHAR = { posix: new RegExp(`[/${BARE}]`), windows: new RegExp(String.raw`[/\\:${BARE}]`) };
const QUOTED_CHAR = { posix: new RegExp(`[ /${NAME}]`, "u"), windows: new RegExp(String.raw`[ /\\:${NAME}]`, "u") };
const PLACE_NAME = new RegExp(`^[ ${NAME}]+$`, "u");
type ReadShell = { changes: Set<string>; deletes: Set<string>; option: RegExp; named: boolean };
// The names are compared as the shell compares them: `del`, `RM` or `rm.cmd` under sh is whatever program of that
// name is on PATH, and is not read.
const SH: ReadShell = { changes: new Set(["cd"]), deletes: new Set(["rm"]), named: false,
  option: /^(?:-[rRfvd]+|--(?:recursive|force|verbose|dir))$/ };
const POWERSHELL: ReadShell = { changes: new Set(["cd", "chdir", "sl", "set-location", "pushd"]), named: true,
  deletes: new Set(["remove-item", "ri", "rm", "rmdir", "rd", "del", "erase"]),
  option: /^-(?:recurse|r|force|fo|verbose|path|literalpath|whatif)$/i };
const ERROR_ACTION = /^-(?:erroraction|ea)$/i, ERROR_ACTIONS = /^(?:silentlycontinue|ignore|continue|stop)$/i, FOLDER_OPTION = /^-(?:path|literalpath)$/i;
// How a number begins to PowerShell (10, 1e1, 0x10, 1kb, .5); a sign is no start of a place anyway.
const NUMBER_START = /^\.?\d/;
type ReadWord = { text: string; quoted: boolean };
type ReadStatement = { words: ReadWord[]; end: ";" | "&&" | "\n" | "" };
type ReadPlace = { full: boolean; names: string[] };
/** What a command read so far has: its shell, how a word is placed, the places to put to the disk, where it may stand, the words that are full paths. */
type Reading = {
  shell: ReadShell; place: (word: ReadWord) => ReadPlace | null; onDisk: (names: string[]) => boolean; folders: string[][]; full: Set<ReadWord>;
};

/** The command as statements of plain words, or null when it holds anything else. */
function plainStatements(command: string, windows: boolean): ReadStatement[] | null {
  const bare = windows ? WORD_CHAR.windows : WORD_CHAR.posix, inQuotes = windows ? QUOTED_CHAR.windows : QUOTED_CHAR.posix, statements: ReadStatement[] = [];
  let words: ReadWord[] = [], text = "", quote = "", closed = false;
  const word = () => { if (text) words.push({ text, quoted: false }); text = ""; closed = false; };
  const statement = (end: ReadStatement["end"]) => { word(); statements.push({ words, end }); words = []; };
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (quote) {
      if (char === quote) { if (!text) return null; words.push({ text, quoted: true }); text = ""; quote = ""; closed = true; }
      else if (inQuotes.test(char)) text += char;
      else return null;
    }
    else if (char === " " || char === "\t") word();
    else if (char === ";") statement(";");
    else if (char === "\n") statement("\n");
    else if (char === "\r" && windows && command[index + 1] === "\n") { statement("\n"); index++; }
    else if (char === "&" && command[index + 1] === "&") { statement("&&"); index++; }
    // A quote ends its word and begins one: text glued to it is another word to the shell, or none.
    else if (closed) return null;
    else if (char === "\"" || char === "'") { if (text) return null; quote = char; }
    else if (bare.test(char)) text += char;
    else return null;
  }
  if (quote) return null;
  statement("");
  // An empty statement is a line with nothing on it or the end after a last `;`. Elsewhere the shells differ on it.
  const odd = statements.some((item, index) => !item.words.length && (item.end === ";" || item.end === "&&" || statements[index - 1]?.end === "&&"));
  return odd ? null : statements.filter(item => item.words.length);
}

/** The working folder's names from its root, or null for one that full paths are not compared with. */
function folderNames(workspace: string, windows: boolean): string[] | null {
  if (!windows && (!workspace.startsWith("/") || workspace.includes("\\"))) return null;
  const names = workspace.slice(windows ? 3 : 1).split(windows ? /[\\/]/ : "/");
  if (names.at(-1) === "") names.pop();
  if (!names.length || names.some(name => !name || /^\.+$|^ | $/.test(name) || (windows && name.endsWith(".")))) return null;
  return windows ? [`${workspace[0].toLowerCase()}:`, ...names] : names;
}

/** A word that is a path of plain names: its names below the working folder (a full path) or from where the command stands. */
function plainPlace(word: ReadWord, root: string[], windows: boolean): ReadPlace | null {
  const { text } = word, drive = windows && /^[a-z]:[\\/]/i.test(text), full = drive || (!windows && text.startsWith("/"));
  if (text.length > READ_PATH || /^[-+@]/.test(text) || (windows && /^[\\/]/.test(text))) return null;
  const rest = text.slice(drive ? 3 : full ? 1 : 0);
  if (rest.includes(":")) return null;
  const names = rest.split(windows ? /[\\/]/ : "/");
  if (names.length > 1 && names.at(-1) === "") names.pop();
  const odd = (name: string) => !PLACE_NAME.test(name) || /^ | $/.test(name) || (windows && name !== "." && name.endsWith("."));
  if (names.some(odd) || (windows && !word.quoted && names.length === 1 && NUMBER_START.test(text))) return null;
  const kept = names.filter(name => name !== ".");
  if (!full) return { full, names: kept };
  // The drive's letter in either case, every name as it is written: a folder on Windows may tell `Proj` from `proj`.
  const from = windows ? [`${text[0].toLowerCase()}:`, ...kept] : kept, lead = windows ? 1 : 0;
  if (from.length < root.length || !root.every((name, index) => name === from[index])) return null;
  return { full, names: kept.slice(root.length - lead) };
}

/** The places a word names: itself for a full path, and for a relative one that path in every folder the command may stand in. */
function targets(word: ReadWord, reading: Reading): string[][] | null {
  const place = reading.place(word);
  if (!place) return null;
  if (place.full) reading.full.add(word);
  return place.full ? [place.names] : reading.folders.map(folder => [...folder, ...place.names]);
}

/** `cd <folder>`: where the command may stand afterwards. The change may fail, so the folders before it stay possible. */
function changedFolders(rest: ReadWord[], reading: Reading): string[][] | null {
  const words = reading.shell.named && rest.length === 2 && !rest[0].quoted && FOLDER_OPTION.test(rest[0].text) ? rest.slice(1) : rest;
  // sh looks for a relative name in the folders of CDPATH first, unless it is written ./name. This reading does not know CDPATH.
  if (!reading.shell.named && !/^\.?\//.test(words[0]?.text ?? "")) return null;
  const places = words.length === 1 ? targets(words[0], reading) : null;
  // The working folder itself is where the command starts; any other folder is put to the disk.
  if (!places?.every(names => !names.length || reading.onDisk(names))) return null;
  const folders = [...new Map([...places, ...reading.folders].map(names => [names.join("/"), names])).values()];
  return folders.length > READ_FOLDERS ? null : folders;
}

/** A deletion: options this reading knows, and places that all lie below the working folder. */
function deletesInside(rest: ReadWord[], reading: Reading): boolean {
  let named = 0;
  for (let index = 0; index < rest.length; index++) {
    const word = rest[index], next = rest[index + 1];
    if (!word.quoted && word.text.startsWith("-")) {
      if (reading.shell.named && ERROR_ACTION.test(word.text) && next && !next.quoted && ERROR_ACTIONS.test(next.text)) index++;
      else if (!reading.shell.option.test(word.text)) return false;
      continue;
    }
    // Not the working folder itself, by a full path or as the folder the command stands in.
    if (!targets(word, reading)?.every(names => names.length > 0 && reading.onDisk(names))) return false;
    named++;
  }
  return named > 0;
}

/**
 * The command with its full paths below the working folder replaced by a relative word, when it is read whole and
 * the disk has every place of it below the working folder; else null.
 */
function readWhole(command: string, workspace: string, below: (path: string) => boolean): string | null {
  const windows = /^[a-z]:[\\/]/i.test(workspace), root = folderNames(workspace, windows);
  if (!root || command.length > READ_SPAN || command.includes("..")) return null;
  const statements = plainStatements(command, windows);
  if (!statements) return null;
  // The places are gathered while the command is read and put to the disk once all of it is: no more than READ_PLACES.
  const base = workspace.replace(/[\\/]+$/, ""), places = new Set<string>();
  const onDisk = (names: string[]) => names.length <= READ_DEPTH && places.add([base, ...names].join(windows ? "\\" : "/")).size <= READ_PLACES;
  const reading: Reading = { shell: windows ? POWERSHELL : SH, place: word => plainPlace(word, root, windows), onDisk, folders: [[]], full: new Set() };
  for (const { words } of statements) {
    const [first, ...rest] = words, verb = first.quoted ? "" : windows ? first.text.toLowerCase() : first.text;
    if (reading.shell.changes.has(verb)) {
      const folders = changedFolders(rest, reading);
      if (!folders) return null;
      reading.folders = folders;
    }
    // Anything but a change of folder or a deletion: another program, which is not read.
    else if (!reading.shell.deletes.has(verb) || !deletesInside(rest, reading)) return null;
  }
  if (![...places].every(below)) return null;
  const written = (word: ReadWord) => reading.full.has(word) ? "./inside" : word.quoted ? `"${word.text}"` : word.text;
  return statements.map(({ words }) => words.map(written).join(" ")).join("; ");
}

/**
 * The first rule a command trips, or null when Auto mode may run it. With the working folder and a look at the disk
 * given, a command that is only changes of folder and deletions (READ above) counts as reaching outside by what is
 * left once its places in that folder are taken out. `below` says of a place whether it lies below the working
 * folder on disk. Without it nothing is read that way: so for a command that does not start in the working folder.
 */
export function destructiveCommand(command: string, workspace = "", below?: (path: string) => boolean): CommandRisk | null {
  return commandRisk(command, workspace, workspace && below ? () => readWhole(command, workspace, below) : undefined);
}

/** The same for the callers in this module, which hand it a command line they put together; that one is not read whole. */
function commandRisk(command: string, workspace: string, read?: () => string | null): CommandRisk | null {
  const host = hostPersistenceRisk(command);
  if (host) return host;
  const joined = unescape(command), reaches = (text: string) => OUTSIDE_WORKSPACE.test(text.replace(REDIRECTION, " "));
  // Whether the command reaches outside the working folder is asked once, when a rule first needs it. It is read
  // whole only when it reaches outside as it stands: then what is left of that once it is read decides. Not a
  // command the rules below read otherwise than it is written (unescape joins a line that ends with `\` to the
  // next, which PowerShell does not): its second line would be a statement to the reading and none to the rules.
  let outside: boolean | undefined;
  const whole = () => (joined === command ? read?.() : null) ?? null;
  const reachesOutside = () => outside ??= reaches(joined) && reaches(whole() ?? joined);
  for (const statement of joined.split(STATEMENT)) {
    const text = statement.trim();
    if (!text) continue;
    for (const rule of RULES) {
      const match = rule.pattern.exec(text);
      if (!match) continue;
      if (rule.outsideOnly && !reachesOutside()) continue;
      // Show the verb, not the pipe or call operator that put it in command position.
      return { kind: rule.kind, match: match[0].replace(/^[|(&]\s*/, "").trim().slice(0, 120), reason: rule.reason };
    }
  }
  // Key files and DPAPI span statements and encoded bodies, so they are judged over the whole command.
  return keyStoreReach(command, { workspace });
}
