import { REGISTERED_NAMES, toolNames, toolSpec, type ToolGroupId } from "./toolRegistry";

/** Shared presentation data, read from each tool's entry in lib/tools/toolRegistry.ts; safe to import in the browser. */
export const STAGE_LABELS: Record<string, string> = Object.fromEntries(REGISTERED_NAMES.map(name => [name, toolSpec(name).label]));
export const STAGE_ICONS: Record<string, string> = Object.fromEntries(REGISTERED_NAMES.flatMap(name => {
  const { icon } = toolSpec(name);
  return icon ? [[name, icon]] : [];
}));

const GROUPS: { id: ToolGroupId; label: string; note: string }[] = [
  { id: "screen", label: "Shared screen", note: "Screens explicitly shared with this bot, or the active Chrome tab when allowed in the paired extension. Enabling window control allows scrolling. Clicks, typing and keys need individual approval unless you enable them for the current sharing session." },
  { id: "computer", label: "Computer diagnostics", note: "Fixed diagnostics and allowed folders." },
  { id: "research", label: "Research", note: "Web search, X.com research, page reading and recall of earlier results." },
  { id: "workspace", label: "Workspace reading", note: "Listing, reading and searching files; viewing images." },
  { id: "editing", label: "Files and commands", note: "Writing and editing files, running commands, preparing a development runtime." },
  // Its own group: adding it to research would change what toolsInGroups(["research"]) gives existing bots.
  { id: "browser", label: "Browser", note: "The built-in private browser: workspace pages, localhost apps and websites; console errors, screenshots, clicking and typing. Desktop app only." },
  { id: "images", label: "Image generation", note: "Generating images with the configured image service." },
  { id: "team", label: "Team", note: "Handing off, delegating read-only work, the team board a delegated teammate reads, an explicitly selected coding worker, scheduling tasks and creating a new teammate." },
  { id: "memory", label: "Memory and history", note: "Long-term notes, the shared profile, past chats and conversation history." },
  { id: "planning", label: "Planning and checks", note: "Questions for you, the plan, the task contract and completion checks." },
  { id: "setup", label: "Setup and integrations", note: "MCP servers, skills and their installation." },
  { id: "accounts", label: "Google accounts", note: "Gmail, Drive and Calendar through granted accounts." },
];
/**
 * The groups a bot's toolset is edited by. Every catalog tool belongs to exactly
 * one group (tests/bot-tools.test.mjs pins that), so a group checkbox is a
 * complete statement and nothing is silently left out.
 */
export const TOOL_GROUPS: { id: ToolGroupId; label: string; note: string; tools: string[] }[] = GROUPS.map(group => ({
  ...group, tools: toolNames(spec => spec.group === group.id) }));
export const ALL_TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_GROUPS.flatMap(group => group.tools));
/** The tool names of the named groups, in catalog-independent order. */
export const toolsInGroups = (ids: string[]) => TOOL_GROUPS.filter(group => ids.includes(group.id)).flatMap(group => group.tools);

/**
 * What approving lets the agent do, in one plain line, for a card read by somebody who cannot judge a tool id:
 * Fixer's approval card asked to allow `run_command` or `control_shared_window` and said nothing else (audit
 * 2026-10-21). The tools that pause for approval; anything else falls back to the card's generic line.
 */
export const APPROVAL_NOTES: Record<string, string> = Object.fromEntries(REGISTERED_NAMES.flatMap(name => {
  const { approvalNote } = toolSpec(name);
  return approvalNote ? [[name, approvalNote]] : [];
}));
