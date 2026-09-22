import type { CommandRisk } from "./types";

/**
 * Commands that end other processes, delete outside the workspace, or change
 * the machine wait for a human even in Auto mode. Observed 2026-09-22: while
 * debugging a browser check, a bot in Auto mode ran `Stop-Process -Force`
 * against every Chrome process outside Program Files. This is a review
 * heuristic over the command text: not an OS sandbox, and not a classifier of
 * every dangerous command. Ordinary build, test and in-workspace cleanup
 * commands must keep running without a prompt, or Auto mode stops being Auto.
 */
const SEGMENT = /\s*(?:;|&&|\|\||\||\r?\n)\s*/;
// Absolute, UNC, home, environment or parent-relative targets. Windows
// single-letter switches such as /s /q /f are not paths.
const OUTSIDE_WORKSPACE = /(?:^|[\s"'=(])(?:[a-z]:[\\/]|\\\\[^\s]|\/(?![a-z]\b)[^\s"']*|~(?:[\\/]|$|\s)|\$env:|\$\{?home\}?\b|%(?:userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|systemroot|windir|homepath|homedrive|temp|tmp)%|\.\.(?:[\\/]|$|\s))/i;
const RULES: { kind: CommandRisk["kind"]; pattern: RegExp; reason: string; outsideOnly?: boolean }[] = [
  { kind: "process-termination", reason: "Ends processes this task did not start; other work on this computer could be lost.",
    pattern: /\b(?:stop-process|taskkill|pkill|killall|wmic\s+process\b[^\n]*\bdelete)\b|(?:^|[\s;&|(])kill\s+(?:-\S+\s+)*(?:\d+|\$\w+|%\d+)/i },
  { kind: "system-power", reason: "Turns off or restarts the computer.",
    pattern: /\b(?:stop-computer|restart-computer)\b|\bshutdown(?:\.exe)?\s+[-\/]|(?:^|[\s;&|(])(?:reboot|poweroff|halt)\b(?!\s*[=:])/i },
  { kind: "disk-or-registry", reason: "Changes disks, partitions or the Windows registry.",
    pattern: /\b(?:format-volume|clear-disk|initialize-disk|remove-partition|diskpart|mkfs(?:\.\w+)?|dd\s+if=|reg(?:\.exe)?\s+delete|remove-item(?:property)?\b[^\n]*\bhk(?:lm|cu|cr|u|cc):|format(?:\.com)?\s+[a-z]:)/i },
  { kind: "history-destroying-git", reason: "Rewrites or discards Git history and uncommitted work.",
    pattern: /\bgit\s+push\b[^\n]*\s(?:--force(?:-with-lease)?|-f)\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\b[^\n]*\s-[a-z]*[fx]/i },
  { kind: "deletion-outside-workspace", reason: "Recursively deletes a location outside the working folder.", outsideOnly: true,
    pattern: /\brimraf\b|\b(?:remove-item|rm|rmdir|rd|del|erase)\b[^\n]*?(?:\s-recurse\b|\s-[a-z]*r[a-z]*\b|\s\/s\b)/i },
];

/** The first rule a command segment trips, or null when Auto mode may run it. */
export function destructiveCommand(command: string): CommandRisk | null {
  for (const segment of command.split(SEGMENT)) {
    const text = segment.trim();
    if (!text) continue;
    for (const rule of RULES) {
      const match = rule.pattern.exec(text);
      if (!match) continue;
      if (rule.outsideOnly && !OUTSIDE_WORKSPACE.test(text.slice(match.index))) continue;
      return { kind: rule.kind, match: match[0].trim().slice(0, 120), reason: rule.reason };
    }
  }
  return null;
}
