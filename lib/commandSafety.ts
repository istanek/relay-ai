import type { CommandRisk } from "./types";

/**
 * Commands that end other processes, delete outside the workspace, change the
 * machine or reach for the app's saved keys wait for a human even in Auto mode. Observed 2026-09-22: while
 * debugging a browser check, a bot in Auto mode ran `Stop-Process -Force`
 * against every Chrome process outside Program Files. This is a review
 * heuristic over the command text: not an OS sandbox, and not a classifier of
 * every dangerous command. Ordinary build, test and in-workspace cleanup
 * commands must keep running without a prompt, or Auto mode stops being Auto.
 *
 * Two rules from the adversarial review of the first version: a verb counts only
 * in command position (statement start, after a pipe, a subshell or a call
 * operator), so `grep -rn pkill` or `git commit -m "reboot"` never pause; and
 * the target of a deletion is judged over the whole command, because the path
 * usually sits in another statement (`Get-ChildItem C:\x | Remove-Item -Recurse`,
 * `cd ~/old; rm -rf .`, `$p = "C:\x"; Remove-Item $p -Recurse`).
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
  // The keys are encrypted at rest (lib/secretStore.ts), but DPAPI decrypts for any process of the same user: a command
  // that names the key files or asks the OS to decrypt is where that protection ends, so it waits for the owner. A path
  // counts anywhere in the command, a decryption by its API names. Wildcards or obfuscated names get past this text check.
  { kind: "key-store-access", reason: "Reaches for the app's saved keys: config.env, the encrypted key store (config.secrets.json) or the operating system's decryption (DPAPI, safeStorage, Keychain). Encryption at rest does not stop a program running as you, so approve only if you asked for this.",
    pattern: rule(String.raw`(?<![\w-])config\.(?:env|secrets)(?![\w-])|\bProtectedData\b|\bUnprotect\b|CryptUnprotectData|\bwin32crypt\b|\bdpapi\b|\bsafeStorage\s*\.\s*decrypt|\bos_crypt\b|\bencrypted_key\b|\bfind-generic-password\b|\bdump-keychain\b`) },
];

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
  return null;
}
