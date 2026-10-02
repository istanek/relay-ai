import type { CommandRisk } from "./types";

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
 * The key-store rule (keyStoreReach) is judged over the whole text and the decoded body of a PowerShell -EncodedCommand,
 * also for a stdio MCP server's command and a script a model writes (lib/toolApprovals.ts); what passes it is listed there.
 */
// Backtick and backslash line continuations are joined first, so a path on the next line still belongs to its command.
const CONTINUATION = /(?:`|\\)\r?\n\s*/g;
// Statements: `;`, `&&`, `||`, newline. A `|` pipeline stays one statement.
const STATEMENT = /\s*(?:;|&&|\|\||\r?\n)\s*/;
// Where a command word may start: statement start, after a pipe, a subshell or a call operator, optionally through sudo.
const AT = String.raw`(?:^|[|(&]\s*)(?:sudo\s+(?:-\S+\s+)*)?`;
// Redirection operands such as `> /dev/null` or `2>$null` are not deletion targets.
const REDIRECTION = /\d?[<>]{1,2}\s*\S+/g;
// Absolute, UNC, MSYS-drive, home, environment or parent-relative targets. Windows
// single-letter switches such as /s /q /f are not paths; /c/Users is.
const OUTSIDE_WORKSPACE = /(?:^|[\s"'=(])(?:[a-z]:[\\/]|\\\\[^\s]|\/(?![a-z]\b(?![\\/]))[^\s"']*|~(?:[\\/]|$|\s)|\$env:|\$\{?home\}?\b|%(?:userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|systemroot|windir|homepath|homedrive|temp|tmp)%|\.\.(?:[\\/]|$|\s))/i;
const rule = (source: string) => new RegExp(source, "i");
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

// ---- Reaching for the app's saved keys (lib/secretStore.ts). They are encrypted at rest, but DPAPI and the Keychain
// decrypt for any process of the same user, so a command that reaches the profile's key files or that decryption is
// where the protection ends: it waits for the owner. Judged over the whole text, not per statement: a `cd` to the
// profile and a bare read are two statements, and a path may be joined from parts (Join-Path, os.path.join). The body
// of a PowerShell -EncodedCommand is decoded and judged too, and any encoded or decode-and-run command asks.
//
// The profile counts by place, not by name alone: the folder `spark-chat` beside an application-data reference
// (%APPDATA%, $env:APPDATA, AppData\Roaming, Application Support) or the running app's own profile path, when the path
// is the folder itself, a key file, Local State, a wildcard or a step back up. Its subfolders (agent\skills, logs) and
// a workspace config.env do not count, so a skill's script, the repository C:\Code\spark-chat or `cp config.env.example
// config.env` run on.
//
// What passes, honestly: names built at run time ('config.' + 'env', character codes, a variable holding part of the
// path), other encodings (hex, compression), a script fetched from the web or written earlier without naming the files
// or the decryption, a script saved as prose (.md, .txt: their text is not judged, reports name DPAPI), a recursive
// search of the whole home folder for key-like text, and anything the user runs. It asks before the obvious; it does
// not contain a model that wants the keys.
const KEY_REASON = "Reaches for the app's saved keys: the profile folder, its config.env or encrypted key store (config.secrets.json, Local State), or the operating system's decryption (DPAPI, safeStorage, Keychain). Encryption at rest does not stop a program running as you, so approve only if you asked for this.";
const OBFUSCATED_REASON = "Runs an encoded command, or decodes one and runs it, which hides from this review what it does, including whether it reaches for the app's saved keys. Approve only if you issued this exact command.";
// The roaming application-data folder the profile sits in, as a shell, a script or a path names it; not LOCALAPPDATA.
const APP_DATA = /(?<!\w)(?:appdata|applicationdata)(?!\w)|application support|(?:~|\$\{?home\}?)[\\/]+\.config\b|\bxdg_config_home\b/i;
// The same as a path a command reads from.
const APP_DATA_PATH = /(?:%appdata%|\$\{?env:appdata\}?|appdata[\\/]+roaming)(?!\w)/gi;
// The profile folder's name (Electron's userData for the package spark-chat) and its 8.3 form; not spark-chat-ui or spark-chat.db.
const PROFILE_NAME = /(?<![\w.~-])(?:spark-chat|spark-~\d+)(?![\w.~-])/gi;
// The key files by name, 8.3 names (CONFIG~1.JSO) included; safeStorage's key file; its JSON fields.
const KEY_FILE = /(?<![\w-])config\.(?:env|secrets)(?![\w-])|(?<![\w-])config~\d/i;
const LOCAL_STATE = /[\\/'"`]local state\b/i;
const STORE_INTERNALS = /\bos_crypt\b|\bencrypted_key\b/i;
// .env files swept from the roaming folder without the profile's name (`$env:APPDATA -Recurse -Filter *.env`).
const ENV_FILE = /(?<![\w-])[\w*?-]*\.env(?![\w-])/i;
// Recursion: -Recurse, /s, find, rg; grep's -r/-R clusters case-sensitively, so PowerShell's -Raw or -Force is none.
const RECURSION = /(?:^|\s)(?:-recurse|--recursive|-depth|\/s)(?![\w-])|(?:^|[\s|;&(])(?:find|rg|fd|tree)\s/i;
const RECURSION_SHORT = /(?:^|\s)-(?:[nilsHwEFovchI]*r[nilsHwEFovchI]*|R[nilsHw]{0,3})(?=\s|$)/;
// DPAPI, Keychain and libsecret decryption by API name, concatenated names (CryptUnprotect' + 'Data) and loaders included.
const DPAPI = /\bProtectedData\b|\bCryptUnprotect|\bUnprotect-CmsMessage\b|\bwin32crypt\b|\bdpapi\b|\bwindll\s*\.\s*crypt32\b|(?:WinDLL|CDLL|LoadLibrary\w*|DllImport|ffi\.Library)\s*\(\s*['"]crypt32|safeStorage\s*(?:\.\s*|\[\s*['"`])decrypt|\bSecureStringTo\w+|\bImport-Clixml\b|\bfind-generic-password\b|\bdump-keychain\b|\bsecret-tool\s+lookup\b/i;
const SHELL = /\b(?:powershell|pwsh)(?:\.exe)?\b/i;
// A switch PowerShell may read as -EncodedCommand (any prefix, -ec, a / or -- form), then its base64 argument.
const ENCODED_FLAG = /(?:^|[\s'"(,])(?:--|[-/])([a-z]+)['"]?[\s:,'"]+([A-Za-z0-9+/]{8,}={0,2})/gi;
// Decoding base64 and running the result, in the shells and runtimes a model reaches for.
const DECODE = /FromBase64String|\bb64decode\b|\bbase64\s+(?:-d|--decode|-D)\b|['"]base64['"]|\batob\s*\(|\bcertutil(?:\.exe)?\s+-decode\b/i;
const EVALUATE = /\b(?:iex|invoke-expression)\b|\[scriptblock\]::create|\beval\s*\(|\bexec\s*\(|\|\s*(?:ba|z|da)?sh\b|\|\s*(?:powershell|pwsh|python3?|node|cmd)(?:\.exe)?\b/i;

/** The bodies of PowerShell -EncodedCommand arguments (UTF-16LE base64), and whether there was one. */
function encodedBodies(text: string): { bodies: string[]; encoded: boolean } {
  const bodies: string[] = [];
  if (!SHELL.test(text)) return { bodies, encoded: false };
  for (const match of text.matchAll(ENCODED_FLAG)) {
    const flag = match[1].toLowerCase();
    if (flag !== "ec" && !"encodedcommand".startsWith(flag)) continue;
    const body = Buffer.from(match[2], "base64").toString("utf16le");
    // PowerShell runs only UTF-16LE text, so random bytes after a `-e` that is no encoded command do not count.
    const readable = [...body].filter(char => /[\t\n\r\x20-\x7e\u00a0-\u024f\u0400-\u04ff]/.test(char)).length;
    if (body && readable / body.length >= 0.8) bodies.push(body);
  }
  return { bodies, encoded: bodies.length > 0 };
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

/** The rest of the path after a folder: up to whitespace, a quote or a separator between arguments. */
const pathAfter = (text: string, index: number) => /^[^\s"'`;|,)\]]*/.exec(text.slice(index))![0];
/** A path past the profile folder reaches for keys when it is the folder itself, a key file, Local State, a wildcard or a step up. */
const reachesFromProfile = (rest: string) => !/^[\\/]+[^\\/]/.test(rest) || /[*?]|~\d|[\\/]\.\.?(?=[\\/]|$)|^[\\/]+(?:config\b|local$)/i.test(rest);

/** Mentions of the profile folder, and the first that reaches for keys. */
function profileMentions(text: string): { named: boolean; reach: RegExpMatchArray | null } {
  const own = ownProfile(), patterns = [...(APP_DATA.test(text) ? [PROFILE_NAME] : []), ...(own ? [own] : [])];
  let named = false;
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
    named = true;
    if (reachesFromProfile(pathAfter(text, match.index + match[0].length))) return { named, reach: match };
  }
  return { named, reach: null };
}

/** The roaming folder read as a whole (nothing after it) or through a wildcard in its first level. */
function appDataRoot(text: string): { match: RegExpMatchArray; wildcard: boolean } | null {
  for (const match of text.matchAll(APP_DATA_PATH)) {
    const rest = pathAfter(text, match.index + match[0].length), first = rest.split(/[\\/]+/)[1] ?? "";
    if (!/^[\\/]+[^\\/]/.test(rest)) return { match, wildcard: false };
    if (/[*?]/.test(first)) return { match, wildcard: true };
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

/**
 * The key-store reach in a command, or in the text a write would put in a file (`command: false`), judged over the
 * whole text. Null when Auto mode may proceed.
 */
export function keyStoreReach(text: string, { command = true }: { command?: boolean } = {}): CommandRisk | null {
  const joined = text.replace(CONTINUATION, " "), decoded = encodedBodies(joined), all = [joined, ...decoded.bodies].join("\n");
  const found = (match: RegExpMatchArray | null | undefined): CommandRisk | null => match ? { kind: "key-store-access", match: match[0].trim().slice(0, 120), reason: KEY_REASON } : null;
  const profile = profileMentions(all), root = appDataRoot(all), keyName = KEY_FILE.exec(all) ?? LOCAL_STATE.exec(all);
  const recursive = RECURSION.test(all) || RECURSION_SHORT.test(all), outside = OUTSIDE_WORKSPACE.test(all.replace(REDIRECTION, " "));
  const risk = found(DPAPI.exec(all)) ?? found(secureStringDecryption(all)) ?? found(STORE_INTERNALS.exec(all)) ?? found(LOCAL_STATE.exec(all))
    ?? found(profile.reach) ?? (profile.named ? found(keyName) : null)
    ?? (root && (root.wildcard || recursive || keyName || ENV_FILE.test(all)) ? found(root.match) : null)
    // A search for the key files by name from outside the workspace: `Get-ChildItem ~ -Recurse -Filter config.env`.
    ?? (keyName && recursive && outside ? found(keyName) : null);
  if (risk) return risk;
  if (decoded.encoded) return { kind: "obfuscated-command", match: "-EncodedCommand", reason: OBFUSCATED_REASON };
  if (command && DECODE.test(all) && EVALUATE.test(all)) return { kind: "obfuscated-command", match: (DECODE.exec(all)?.[0] ?? "base64").slice(0, 120), reason: OBFUSCATED_REASON };
  return null;
}

/** The first rule a command trips, or null when Auto mode may run it. */
export function destructiveCommand(command: string): CommandRisk | null {
  const joined = command.replace(CONTINUATION, " ");
  const outside = OUTSIDE_WORKSPACE.test(joined.replace(REDIRECTION, " "));
  for (const statement of joined.split(STATEMENT)) {
    const text = statement.trim();
    if (!text) continue;
    for (const rule of RULES) {
      const match = rule.pattern.exec(text);
      if (!match) continue;
      if (rule.outsideOnly && !outside) continue;
      // Show the verb, not the pipe or call operator that put it in command position.
      return { kind: rule.kind, match: match[0].replace(/^[|(&]\s*/, "").trim().slice(0, 120), reason: rule.reason };
    }
  }
  // Key files and DPAPI span statements and encoded bodies, so they are judged over the whole command.
  return keyStoreReach(command);
}
