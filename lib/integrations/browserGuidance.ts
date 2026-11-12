import type { BrowserBridge } from "./browserTypes";

/**
 * What points agents from browser CLIs and browser skills to the built-in browser tool (docs/BROWSER.md, "Agent
 * guidance"). Agents drove Chrome through the agent-browser CLI skill, which starts PowerShell and an x64-emulated CLI
 * for every step; one page open hung until the 120 s command timeout. Two nudges, both fixed text, neither blocking:
 * lib/tools/skills.ts notes every enabled browser-like skill in the prompt's head, and lib/agent/runLoopDispatch.ts adds a hint to
 * the first browser-like run_command result of a run whose speaker has the tool. The skill stays enabled and the
 * command runs.
 *
 * No runtime imports: lib/tools/skills.ts asks whether the tool exists, and lib/integrations/browserTool.ts reaches lib/tools/tools.ts, which
 * imports lib/tools/skills.ts.
 */

/** Main's bridge (electron/browser-sessions.js, lib/integrations/browserTypes.ts), when this server runs inside the desktop app. */
export function browserBridge(): BrowserBridge | undefined {
  const bridge = (globalThis as typeof globalThis & { __sparkChatBrowser?: BrowserBridge }).__sparkChatBrowser;
  return bridge?.version === 1 ? bridge : undefined;
}
/** Static per process: main installs the bridge before the server starts, so neither the catalog nor the prompt's head changes within a process. */
export const browserAvailable = (): boolean => Boolean(browserBridge());

/** A skill that drives a browser, by its name or description. */
const BROWSER_SKILL = /\b(browser|chrom(e|ium)|playwright|puppeteer|selenium|headless)\b/i;
/**
 * The same bytes on every request, since the head is the start of every prompt cache. Worded for a bot whose list
 * lacks the tool and for a skill that only mentions a browser: the tool replaces the skill for pages, nothing else.
 */
export const BROWSER_SKILL_NOTE = "If a Chrome tab or window is shared, use its shared-screen tools; never replace it with a private browser or browser CLI. Otherwise, if you have the browser tool, prefer it to this skill for viewing, testing and clicking pages, unless the user asks for this skill.";
export const isBrowserSkill = (skill: { name: string; description: string }): boolean => BROWSER_SKILL.test(skill.name) || BROWSER_SKILL.test(skill.description);

/** A command line that drives or opens a browser: the CLI skill, a headless Edge or Chrome, automation libraries, a page or a browser opened from the shell. */
const BROWSER_COMMAND = new RegExp([
  /agent-browser/,
  /\b(msedge|chrome|chromium)(\.exe)?\b.*--(headless|screenshot|dump-dom)/,
  /\b(playwright|puppeteer|selenium)\b/,
  /\b(Start-Process|saps|start|Invoke-Item|ii|explorer(\.exe)?|open|xdg-open)\s+(-(File)?Path\s+)?("[^"]*\.html?"|'[^']*\.html?'|[^\s"']+\.html?\b)/,
  /\b(Start-Process|saps|start)\s+(-FilePath\s+)?["']?(msedge|chrome|firefox)\b/,
].map(part => part.source).join("|"), "i");
export const BROWSER_COMMAND_HINT = "The built-in browser tool does this in one call: browser {\"action\":\"open\",\"url\":\"<file>.html\"} returns console errors, failed requests and a canvas check; use action screenshot for an image.";
export const isBrowserCommand = (command: unknown): boolean => typeof command === "string" && BROWSER_COMMAND.test(command);
