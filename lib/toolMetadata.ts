/** Shared presentation data; safe to import in the browser. */
export const STAGE_LABELS: Record<string, string> = {
  view_shared_screen: "Viewing your shared screen",
  read_chrome_tab: "Reading your Chrome tab",
  control_shared_window: "Controlling your shared window",
  computer_info: "Checking this computer", computer_files: "Reading an allowed folder",
  google_list_accounts: "Checking Google account access",
  gmail_search: "Searching Gmail", gmail_read_messages: "Reading selected emails", gmail_read_thread: "Reading an email thread", gmail_read_attachment: "Reading an email attachment",
  drive_search: "Searching Google Drive", drive_read_document: "Reading a Google document",
  calendar_list_calendars: "Listing Google calendars", calendar_list_events: "Reading calendar events",
  handoff_to_bot: "Handing off to a teammate",
  delegate_tasks: "Working with delegated agents",
  team_message: "Communicating with the coordinator",
  dispatch_coding_worker: "Working with the coding worker",
  schedule_task: "Scheduling a task",
  ensure_runtime: "Preparing the development environment",
  install_skill: "Installing a skill",
  install_mcp_server: "Setting up an MCP server", mcp_list_servers: "Checking MCP connections",
  mcp_list_tools: "Discovering MCP tools", mcp_call: "Using an MCP tool", read_skill: "Reading a skill",
  learn_run: "Remembering useful lessons",
  generate_image: "Generating an image",
  view_image: "Viewing an image",
  web_search: "Searching the web", fetch_page: "Reading a page", obs_recall: "Recalling an earlier result",
  browser: "Using the browser",
  list_files: "Looking through the workspace", read_file: "Reading a file", write_file: "Writing a file", create_bot: "Creating a bot", update_bot: "Changing a bot",
  run_command: "Running a command", edit_file: "Editing a file", search_files: "Searching files",
  update_plan: "Updating the plan", history_recall: "Recalling conversation history",
  set_task_contract: "Defining the task", verify_task: "Checking completion",
  review_answer: "Reviewing the answer with Jev",
  recover_output: "Recovering from response limit",
  recover_stream: "Recovering interrupted response",
  x_search: "Researching X.com",
  memory: "Updating long-term memory", session_search: "Searching past chats", user_profile: "Working with your profile",
};
export const STAGE_ICONS: Record<string, string> = {
  read_chrome_tab: "globe",
  computer_info: "chart", computer_files: "folder",
  google_list_accounts: "list", gmail_search: "search", gmail_read_messages: "docs", gmail_read_thread: "docs", gmail_read_attachment: "docs",
  drive_search: "search", drive_read_document: "docs", calendar_list_calendars: "list", calendar_list_events: "list",
  ensure_runtime: "chart",
  install_skill: "docs",
  install_mcp_server: "chart", mcp_list_servers: "list",
  mcp_list_tools: "list", mcp_call: "chart", read_skill: "docs",
  generate_image: "photo",
  view_image: "photo",
  web_search: "search", fetch_page: "docs", obs_recall: "list", list_files: "folder", read_file: "docs",
  browser: "globe",
  write_file: "draft", create_bot: "spark", run_command: "chart", edit_file: "draft", search_files: "search", update_plan: "list", history_recall: "list",
  set_task_contract: "list", verify_task: "chart",
  review_answer: "chart",
  recover_output: "list",
  recover_stream: "list",
  x_search: "search",
  memory: "list", session_search: "search", user_profile: "list",
  schedule_task: "list", team_message: "list",
};

/**
 * The groups a bot's toolset is edited by. Every catalog tool belongs to exactly
 * one group (tests/bot-tools.test.mjs pins that), so a group checkbox is a
 * complete statement and nothing is silently left out.
 */
export const TOOL_GROUPS: { id: string; label: string; note: string; tools: string[] }[] = [
  { id: "screen", label: "Shared screen", note: "Screens explicitly shared with this bot, or the active Chrome tab when allowed in the paired extension. Enabling window control allows scrolling. Clicks, typing and keys need individual approval unless you enable them for the current sharing session.", tools: ["view_shared_screen", "read_chrome_tab", "control_shared_window"] },
  { id: "computer", label: "Computer diagnostics", note: "Fixed diagnostics and allowed folders.", tools: ["computer_info", "computer_files"] },
  { id: "research", label: "Research", note: "Web search, X.com research, page reading and recall of earlier results.", tools: ["web_search", "x_search", "fetch_page", "obs_recall"] },
  { id: "workspace", label: "Workspace reading", note: "Listing, reading and searching files; viewing images.", tools: ["list_files", "read_file", "search_files", "view_image"] },
  { id: "editing", label: "Files and commands", note: "Writing and editing files, running commands, preparing a development runtime.", tools: ["write_file", "edit_file", "run_command", "ensure_runtime"] },
  // Its own group: adding it to research would change what toolsInGroups(["research"]) gives existing bots.
  { id: "browser", label: "Browser", note: "The built-in private browser: workspace pages, localhost apps and websites; console errors, screenshots, clicking and typing. Desktop app only.", tools: ["browser"] },
  { id: "images", label: "Image generation", note: "Generating images with the configured image service.", tools: ["generate_image"] },
  { id: "team", label: "Team", note: "Handing off, delegating read-only work, an explicitly selected coding worker, scheduling tasks and creating a new teammate.", tools: ["handoff_to_bot", "delegate_tasks", "dispatch_coding_worker", "team_message", "schedule_task", "create_bot", "update_bot"] },
  { id: "memory", label: "Memory and history", note: "Long-term notes, the shared profile, past chats and conversation history.", tools: ["memory", "user_profile", "history_recall", "session_search"] },
  { id: "planning", label: "Planning and checks", note: "The plan, the task contract and completion checks.", tools: ["update_plan", "set_task_contract", "verify_task"] },
  { id: "setup", label: "Setup and integrations", note: "MCP servers, skills and their installation.", tools: ["mcp_list_servers", "mcp_list_tools", "mcp_call", "install_mcp_server", "install_skill", "read_skill"] },
  { id: "accounts", label: "Google accounts", note: "Gmail, Drive and Calendar through granted accounts.", tools: ["google_list_accounts", "gmail_search", "gmail_read_messages", "gmail_read_thread", "gmail_read_attachment", "drive_search", "drive_read_document", "calendar_list_calendars", "calendar_list_events"] },
];
export const ALL_TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_GROUPS.flatMap(group => group.tools));
/** The tool names of the named groups, in catalog-independent order. */
export const toolsInGroups = (ids: string[]) => TOOL_GROUPS.filter(group => ids.includes(group.id)).flatMap(group => group.tools);

/**
 * What approving lets the agent do, in one plain line, for a card read by somebody who cannot judge a tool id:
 * Fixer's approval card asked to allow `run_command` or `control_shared_window` and said nothing else (audit
 * 2026-10-21). The tools that pause for approval; anything else falls back to the card's generic line.
 */
export const APPROVAL_NOTES: Record<string, string> = {
  run_command: "Runs the command shown below on this computer, with your Windows permissions.",
  ensure_runtime: "Downloads and sets up the development runtime shown below.",
  control_shared_window: "Clicks, types or presses a key in the window you shared.",
  write_file: "Creates or replaces the file shown below.",
  edit_file: "Changes part of the file shown below.",
  verify_task: "Runs the checks shown below to confirm the result.",
  install_skill: "Downloads and installs the skill shown below.",
  install_mcp_server: "Sets up the tool server shown below.",
};
