import type { Role } from "../harness/completion";
import { CONTROL, LOCAL_WRITE, MIXED, policy, READ, UNKNOWN, WORKSPACE_WRITE, WRITE, type ToolExecutionPolicy } from "./toolExecutionPolicy";

/**
 * What the harness needs to know about each tool, in one table: one entry per tool, one property per question a rule
 * asks about it. The rules stay where they are (who may call what in lib/team/workerPolicy.ts, approvals in
 * lib/tools/toolApprovals.ts, outside text in lib/tools/untrustedContent.ts, ...) and read their answer here, instead
 * of each keeping a list of names that a new tool could be missing from. A property an entry leaves out, and every
 * property of a name with no entry, has the most restrictive value (RESTRICTIVE). The definitions a model reads stay
 * beside their code (`tools[]` in lib/tools/tools.ts); tests/bot-tools.test.mjs and tests/tool-execution-policy.test.mjs
 * fail when a catalog tool has no entry here.
 * Pure data: safe to import in the browser.
 */
export type ToolGroupId = "screen" | "computer" | "research" | "workspace" | "editing" | "browser" | "images" | "team" | "memory"
  | "planning" | "setup" | "accounts";
export type WorkerRole = Exclude<Role, "owner">;
export type ToolSpec = Readonly<{
  /** The bot-settings group (lib/tools/toolMetadata.ts); null for a step the run records itself, which no model calls. */
  group: ToolGroupId | null;
  /** What the chat shows while it runs, and its icon. */
  label: string;
  icon?: string;
  execution: ToolExecutionPolicy;
  /** Where a proposed action can carry text for another service. Never an authorization rule. */
  delivery?: "service" | "command";
  /** Ask mode shows an approval card before it runs (approveCodingAction). verify_task asks only for command checks. */
  asksFirst: boolean;
  /** Its approval card may offer "Stop asking": false where another consent stands behind the card. */
  stopAsking: boolean;
  /** The approval card's plain line on what approving lets the agent do. */
  approvalNote?: string;
  /** The worker roles that may call it; the owner may call every tool. */
  workers: readonly WorkerRole[];
  /** A coding coordinator may call it; the work it may not do itself goes to its worker. */
  coordinator: boolean;
  /** For a bot with computer access settings (lib/security/computerAccessPolicy.ts): a fixed diagnostic, a command that
   * needs the "ask" setting, the shared window with its own grant, or refused. */
  computer: "diagnostic" | "command" | "window" | "refused";
  /** Its result counts as text someone else wrote (lib/tools/untrustedContent.ts): always, through the recorded
   * provenance of Google content, or never. */
  outsideText: "always" | "by-provenance" | "never";
  /** It runs a command or code by its nature. A call that runs one by its arguments (a verify_command, a command
   * check) is counted by the command itself. */
  runsCode: boolean;
  /** Taking back the exchange that called it (lib/agent/turnRewind.ts) leaves nothing behind it. */
  rewindSafe: boolean;
  /** It writes a workspace file and returns its path and hash. */
  writesFiles: boolean;
  /** It records the agent's own plan or contract: neither evidence about the task nor a stall. */
  bookkeeping: boolean;
}>;
type Entry = Partial<ToolSpec> & Pick<ToolSpec, "group" | "label">;

export const RESTRICTIVE: ToolSpec = Object.freeze({ group: null, label: "", execution: UNKNOWN, asksFirst: true, stopAsking: false,
  workers: Object.freeze([]), coordinator: false, computer: "refused", outsideText: "always", runsCode: true, rewindSafe: false,
  writesFiles: false, bookkeeping: false });

const EVERY_WORKER: readonly WorkerRole[] = ["implementation", "consultation", "specialist"];
const ADVISERS: readonly WorkerRole[] = ["consultation", "specialist"];

/** In bot-settings group order; a group lists its tools in this order. */
const ENTRIES: Record<string, Entry> = {
  view_shared_screen: { group: "screen", label: "Viewing your shared screen", execution: READ, asksFirst: false, coordinator: true,
    computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  read_chrome_tab: { group: "screen", label: "Reading your Chrome tab", icon: "globe", execution: MIXED, asksFirst: false, coordinator: true,
    computer: "diagnostic", outsideText: "always", runsCode: false, rewindSafe: true },
  // Native screen input has its own live grant and settlement path, and asks for every action in either mode.
  control_shared_window: { group: "screen", label: "Controlling your shared window", execution: policy("write", false, true),
    approvalNote: "Clicks, types or presses a key in the window you shared.", coordinator: true, computer: "window", outsideText: "never",
    runsCode: false },

  computer_info: { group: "computer", label: "Checking this computer", icon: "chart", execution: READ, asksFirst: false, coordinator: true,
    computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  computer_files: { group: "computer", label: "Reading an allowed folder", icon: "folder", execution: READ, asksFirst: false,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },

  web_search: { group: "research", label: "Searching the web", icon: "search", execution: READ, asksFirst: false, workers: ADVISERS,
    coordinator: true, computer: "diagnostic", outsideText: "always", runsCode: false, rewindSafe: true },
  x_search: { group: "research", label: "Researching X.com", icon: "search", execution: READ, asksFirst: false, workers: ADVISERS,
    coordinator: true, computer: "diagnostic", outsideText: "always", runsCode: false, rewindSafe: true },
  // The renderer may run page scripts. Only the inner, bounded GET transport retries.
  fetch_page: { group: "research", label: "Reading a page", icon: "docs", execution: policy("mixed", false, false, "plain-http-get"),
    asksFirst: false, workers: ADVISERS, coordinator: true, computer: "diagnostic", outsideText: "always", runsCode: false, rewindSafe: true },
  obs_recall: { group: "research", label: "Recalling an earlier result", icon: "list", execution: READ, asksFirst: false,
    workers: EVERY_WORKER, coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },

  list_files: { group: "workspace", label: "Looking through the workspace", icon: "folder", execution: READ, asksFirst: false,
    workers: EVERY_WORKER, coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  read_file: { group: "workspace", label: "Reading a file", icon: "docs", execution: READ, asksFirst: false, workers: EVERY_WORKER,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  search_files: { group: "workspace", label: "Searching files", icon: "search", execution: READ, asksFirst: false, workers: EVERY_WORKER,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  view_image: { group: "workspace", label: "Viewing an image", icon: "photo", execution: READ, asksFirst: false, workers: EVERY_WORKER,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },

  write_file: { group: "editing", label: "Writing a file", icon: "draft", execution: LOCAL_WRITE, stopAsking: true,
    approvalNote: "Creates or replaces the file shown below.", workers: ["specialist", "implementation"], outsideText: "never",
    runsCode: false, writesFiles: true },
  edit_file: { group: "editing", label: "Editing a file", icon: "draft", execution: LOCAL_WRITE, stopAsking: true,
    approvalNote: "Changes part of the file shown below.", workers: ["specialist", "implementation"], outsideText: "never",
    runsCode: false, writesFiles: true },
  run_command: { group: "editing", label: "Running a command", icon: "chart", execution: policy("mixed", true, true), stopAsking: true,
    delivery: "command",
    approvalNote: "Runs the command shown below on this computer, with your Windows permissions.", workers: ["implementation"],
    computer: "command", outsideText: "never", runsCode: true },
  ensure_runtime: { group: "editing", label: "Preparing the development environment", icon: "chart", execution: policy("write", true),
    stopAsking: true, approvalNote: "Downloads and sets up the development runtime shown below.", computer: "command", outsideText: "never",
    runsCode: true },

  // Its consent to a site is asked by the browser itself.
  browser: { group: "browser", label: "Using the browser", icon: "globe", execution: MIXED, asksFirst: false, workers: EVERY_WORKER,
    coordinator: true, outsideText: "always", runsCode: false },

  generate_image: { group: "images", label: "Generating an image", icon: "photo", execution: WORKSPACE_WRITE, asksFirst: false,
    workers: ["specialist"], coordinator: true, outsideText: "never", runsCode: false, writesFiles: true },

  // A handoff and a schedule are confirmed by the user on their own cards.
  handoff_to_bot: { group: "team", label: "Handing off to a teammate", execution: CONTROL, asksFirst: false, outsideText: "never",
    runsCode: false },
  delegate_tasks: { group: "team", label: "Working with delegated agents", execution: CONTROL, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false },
  // Offered only while a batch of the run goes on beside it (lib/team/detachedBatch.ts): outside that there is nobody to stop.
  stop_teammate: { group: "team", label: "Stopping a teammate", execution: CONTROL, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false },
  // Offered only in a run of a repeating task that keeps to one chat (standingTaskAt in lib/storage/db.ts).
  report_goal_reached: { group: "team", label: "Reporting the goal reached", execution: CONTROL, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false },
  dispatch_coding_worker: { group: "team", label: "Working with the coding worker", execution: CONTROL, asksFirst: false,
    coordinator: true, outsideText: "never", runsCode: false },
  schedule_task: { group: "team", label: "Scheduling a task", icon: "list", execution: WRITE, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false },
  // What the other delegated runs of a task noted, read and answered (lib/team/teamBoard.ts). Their text is another
  // agent's and can repeat a page: outside text. For the teammates that advise (owner's sign-off, 2026-12-05); a coding
  // worker has its coordinator's batch and reads no one else's, and a bot with computer access is refused.
  team_board: { group: "team", label: "Reading the team board", icon: "list", execution: READ, asksFirst: false, workers: ADVISERS,
    outsideText: "always", runsCode: false, rewindSafe: true },
  read_bot_instructions: { group: "team", label: "Reading teammate instructions", execution: READ, outsideText: "always",
    runsCode: false, rewindSafe: true },
  create_bot: { group: "team", label: "Creating a bot", icon: "spark", execution: WRITE, stopAsking: true, coordinator: true,
    outsideText: "never", runsCode: false },
  update_bot: { group: "team", label: "Changing a bot", execution: WRITE, stopAsking: true, coordinator: true, outsideText: "never",
    runsCode: false },

  memory: { group: "memory", label: "Updating long-term memory", icon: "list", execution: MIXED, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false },
  user_profile: { group: "memory", label: "Working with your profile", icon: "list", execution: MIXED, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false },
  history_recall: { group: "memory", label: "Recalling conversation history", icon: "list", execution: READ, asksFirst: false,
    workers: EVERY_WORKER, coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  session_search: { group: "memory", label: "Searching past chats", icon: "search", execution: READ, asksFirst: false, coordinator: true,
    computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },

  // Only an interactive owner can ask. A choice supplies information and cannot authorize a tool.
  ask_user: { group: "planning", label: "Waiting for your answer", icon: "list", execution: CONTROL, asksFirst: false,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },
  update_plan: { group: "planning", label: "Updating the plan", icon: "list", execution: CONTROL, asksFirst: false, workers: EVERY_WORKER,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true, bookkeeping: true },
  set_task_contract: { group: "planning", label: "Defining the task", icon: "list", execution: CONTROL, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false, rewindSafe: true, bookkeeping: true },
  revise_checks: { group: "planning", label: "Revising checks", icon: "list", execution: CONTROL, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false, rewindSafe: true, bookkeeping: true },
  // Verification may execute commands; it must never inherit read retry semantics. Its command checks are asked for
  // and counted as commands where they run.
  verify_task: { group: "planning", label: "Checking completion", icon: "chart", execution: policy("mixed", true), asksFirst: false,
    stopAsking: true, approvalNote: "Runs the checks shown below to confirm the result.", workers: ["implementation"], coordinator: true,
    outsideText: "never", runsCode: false },

  mcp_list_servers: { group: "setup", label: "Checking MCP connections", icon: "list", execution: READ, asksFirst: false, coordinator: true,
    outsideText: "never", runsCode: false, rewindSafe: true },
  // Discovery may start an arbitrary local stdio server. It owns an operation until initialization/listing settles,
  // just like an explicit MCP invocation.
  mcp_list_tools: { group: "setup", label: "Discovering MCP tools", icon: "list", execution: policy("mixed", true, true), asksFirst: false,
    coordinator: true, outsideText: "never", runsCode: false, rewindSafe: true },
  mcp_call: { group: "setup", label: "Using an MCP tool", icon: "chart", execution: policy("unknown", true, true), stopAsking: true,
    delivery: "service",
    outsideText: "always", runsCode: true },
  install_mcp_server: { group: "setup", label: "Setting up an MCP server", icon: "chart", execution: policy("write", true), stopAsking: true,
    approvalNote: "Sets up the tool server shown below.", outsideText: "never", runsCode: true },
  install_skill: { group: "setup", label: "Installing a skill", icon: "docs", execution: policy("write", true), stopAsking: true,
    approvalNote: "Downloads and installs the skill shown below.", outsideText: "never", runsCode: true },
  read_skill: { group: "setup", label: "Reading a skill", icon: "docs", execution: READ, asksFirst: false, workers: EVERY_WORKER,
    coordinator: true, computer: "diagnostic", outsideText: "never", runsCode: false, rewindSafe: true },

  google_list_accounts: { group: "accounts", label: "Checking Google account access", icon: "list", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "never", runsCode: false, rewindSafe: true },
  gmail_search: { group: "accounts", label: "Searching Gmail", icon: "search", execution: READ, asksFirst: false, workers: ADVISERS,
    coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },
  gmail_read_messages: { group: "accounts", label: "Reading selected emails", icon: "docs", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },
  gmail_read_thread: { group: "accounts", label: "Reading an email thread", icon: "docs", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },
  gmail_read_attachment: { group: "accounts", label: "Reading an email attachment", icon: "docs", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "by-provenance", runsCode: false },
  drive_search: { group: "accounts", label: "Searching Google Drive", icon: "search", execution: READ, asksFirst: false, workers: ADVISERS,
    coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },
  drive_read_document: { group: "accounts", label: "Reading a Google document", icon: "docs", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },
  gmail_write: { group: "accounts", label: "Changing Gmail", icon: "docs", execution: WORKSPACE_WRITE,
    approvalNote: "Creates a draft, sends an email or moves one message to Trash.", outsideText: "by-provenance", runsCode: false },
  drive_write: { group: "accounts", label: "Writing to Google Drive", icon: "docs", execution: WORKSPACE_WRITE,
    approvalNote: "Creates, changes or moves the specified Drive item to Trash.", outsideText: "by-provenance", runsCode: false },
  calendar_write: { group: "accounts", label: "Changing Google Calendar", icon: "list", execution: WORKSPACE_WRITE,
    approvalNote: "Creates, changes or cancels one calendar event. Google may notify guests.", outsideText: "by-provenance", runsCode: false },
  calendar_list_calendars: { group: "accounts", label: "Listing Google calendars", icon: "list", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },
  calendar_list_events: { group: "accounts", label: "Reading calendar events", icon: "list", execution: READ, asksFirst: false,
    workers: ADVISERS, coordinator: true, outsideText: "by-provenance", runsCode: false, rewindSafe: true },

  // Steps the run records itself (lib/agent/execution.ts, runLoopTurn.ts): no model calls them, and their text is the harness's.
  learn_run: { group: null, label: "Remembering useful lessons", outsideText: "never" },
  review_answer: { group: null, label: "Reviewing the answer with Jev", icon: "chart", outsideText: "never", rewindSafe: true },
  recover_output: { group: null, label: "Recovering from response limit", icon: "list", outsideText: "never", rewindSafe: true },
  recover_stream: { group: null, label: "Recovering interrupted response", icon: "list", outsideText: "never", rewindSafe: true },
};

const SPECS: Readonly<Record<string, ToolSpec>> = Object.freeze(Object.fromEntries(Object.entries(ENTRIES)
  .map(([name, entry]) => [name, Object.freeze({ ...RESTRICTIVE, ...entry, workers: Object.freeze([...entry.workers ?? []]) })])));
/** Every name in the table, tools and the run's own steps, in table order. */
export const REGISTERED_NAMES: readonly string[] = Object.freeze(Object.keys(SPECS));

/** A tool's properties; a name with no entry gets RESTRICTIVE. */
export const toolSpec = (name: string): ToolSpec => Object.hasOwn(SPECS, name) ? SPECS[name] : RESTRICTIVE;
/** The registered names whose properties satisfy `where`, in table order. */
export const toolNames = (where: (spec: ToolSpec) => boolean): string[] => REGISTERED_NAMES.filter(name => where(SPECS[name]));

/** The catalog's execution policies, one per tool a model can call. */
export const TOOL_EXECUTION_POLICIES: Readonly<Record<string, ToolExecutionPolicy>> = Object.freeze(Object.fromEntries(
  toolNames(spec => spec.group !== null).map(name => [name, SPECS[name].execution])));
export const toolExecutionPolicy = (name: string): ToolExecutionPolicy => toolSpec(name).execution;

/** The steps the run records itself: lessons after it, Jev's review, the two recoveries. */
export const RUN_RECORDS: readonly string[] = toolNames(spec => spec.group === null);
export const FILE_WRITERS: readonly string[] = toolNames(spec => spec.writesFiles);
/** The tools whose images are frames of the user's own screen or Chrome tab. */
export const SCREEN_TOOLS: readonly string[] = toolNames(spec => spec.group === "screen");
/** The tools that read the local workspace: listing, reading and searching files, viewing images. */
export const WORKSPACE_READERS: readonly string[] = toolNames(spec => spec.group === "workspace");
export const BOOKKEEPING_TOOLS: readonly string[] = toolNames(spec => spec.bookkeeping);
/** What a coding coordinator hands to its worker: the tools a coding worker has and its coordinator may not call. */
export const CODE_CHANGING_TOOLS: readonly string[] = toolNames(spec => spec.workers.includes("implementation") && !spec.coordinator);
