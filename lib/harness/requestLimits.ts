import { outsideFences } from "./requestedSpans";

/** An explicit sentinel on a direct file-reading instruction. Only the latest
 * instruction can impose it. Generic EOF and examples are not literal data. */
export function requestedReadMarker(request: string): string | undefined {
  for (const sentence of outsideFences(request).split(/[.!?;](?:\s+|$)|\n/u)) {
    const text = sentence.trim();
    if (!/^(?:please +)?(?:read|open|start with|follow|use|scan)\b/i.test(text) || !/\bread_file\b/.test(text)) continue;
    const match = /\buntil\s+(?:you\s+(?:see|find|reach)\s+)?(?:the\s+marker\s+)?([`"']?)([A-Z][A-Z0-9_-]{2,63})\1$/.exec(text);
    if (match && (match[1] || !["EOF", "EOL"].includes(match[2]))) return match[2];
  }
}

/** Direct restrictions on workspace discovery. A quoted example or a qualified
 * restriction on one subfolder must never become a task-wide rule. */
export function restrictedDiscovery(requests: readonly string[]) {
  const restricted = new Set<string>();
  for (const request of requests) {
    for (const raw of outsideFences(request).split(/[.!?;](?:\s+|$)|\n/u)) {
      const directive = raw.trim().toLowerCase().replace(/^please +/, "");
      const match = /^(do not|don't|you may) (.+)$/.exec(directive);
      if (!match) continue;
      const action = match[2].replace(/^(?:use|run) (?:any |the )?/, "")
        .replace(/ (?:the |this |workspace )?(?:folder|directory|workspace|files|tools?)$/, "");
      const names = action.split(/ (?:or|and) /).map(word => {
        if (/^(?:list|list_files|directory listing)$/.test(word)) return "list_files";
        if (/^(?:search|search_files)$/.test(word)) return "search_files";
        return "";
      });
      if (names.includes("")) continue;
      for (const name of names) {
        if (match[1] === "you may") restricted.delete(name);
        else restricted.add(name);
      }
    }
  }
  return restricted;
}
