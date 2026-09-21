import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, extname, join } from "node:path";
import { resolveInside } from "./workspace";
import { findDevelopmentExecutable } from "./runtimePaths";

export type SkillCompatibility = { status: "instructions-only" | "review-required" | "blocked"; notes: string[]; scripts: string[]; dependencies: string[]; runtimes: { name: string; path: string | null }[]; tools: { requested: string; equivalent: string | null }[] };
const equivalents: Record<string, string> = { Read: "read_file / read_skill", Write: "write_file", Edit: "edit_file", Glob: "list_files (no glob expressions)", Grep: "search_files (literal matching)", Bash: "run_command", WebFetch: "fetch_page", WebSearch: "web_search", TodoWrite: "update_plan", read_file: "read_file", write_file: "write_file", edit_file: "edit_file", list_files: "list_files", search_files: "search_files", run_command: "run_command", web_search: "web_search", fetch_page: "fetch_page", read_skill: "read_skill", update_plan: "update_plan", mcp_call: "mcp_call", mcp_list_tools: "mcp_list_tools" };
function executable(names: string[]) {
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const directory of (process.env.PATH || "").split(delimiter).filter(Boolean)) for (const name of names) for (const extension of extensions) {
    const path = join(directory, name + extension);
    // Windows App Execution Aliases may only open the Store; don't report them as an installed runtime.
    if (/[/\\]WindowsApps[/\\]/i.test(path)) continue;
    try { if (statSync(path).isFile()) return path; } catch { /* Missing executable. */ }
  }
  return null;
}
export function inspectSkill(path: string, content: string, allowed: string[], compatibility = "", extraFields: string[] = []): SkillCompatibility {
  const notes: string[] = [], scripts: string[] = [], dependencies: string[] = [], required = new Set<string>(); let blocked = false, visited = 0, total = 0;
  const tools = allowed.map(requested => ({ requested, equivalent: equivalents[requested] || null }));
  if (tools.some(tool => !tool.equivalent)) { blocked = true; notes.push("Unknown tools or scoped allowed-tools patterns need adaptation. This harness cannot enforce Claude's tool permission syntax."); }
  if (allowed.length) notes.push("allowed-tools does not grant permissions here. Application approval settings remain authoritative; listed equivalents are compatibility guidance, not a per-skill sandbox.");
  // A Markdown language label (or Claude's Bash tool name) is not proof that
  // Bash is required: ordinary python/qpdf commands also run in PowerShell.
  if (/\b(?:bash|sh)\s+(?:["']?[^\s"']*\.sh\b|scripts\/)|\b(?:requires?|needs?)\s+bash\b/i.test(content + "\n" + compatibility)) required.add("bash");
  if (allowed.includes("Bash") || /```(?:bash|sh)\b/i.test(content)) notes.push("Shell examples and Claude's Bash tool map to run_command. On Windows adapt commands to PowerShell; a bash-labelled code block alone does not require Bash. Check any external CLI programs before using them.");
  if (allowed.some(tool => ["Glob", "Grep"].includes(tool))) notes.push("Glob/Grep equivalents provide folder listing and literal search. Regex/glob syntax needs adapting or an explicit command.");
  if (extraFields.length) { blocked = true; notes.push(`Claude-specific fields are not implemented: ${extraFields.join(", ")}. Adapt or remove them before enabling.`); }
  if (compatibility) notes.push(`Author requirements: ${compatibility.slice(0, 500)}`);
  const scan = (folder: string, depth: number) => {
    if (depth > 4) { notes.push("Directory depth limit reached; inspect remaining resources manually."); return; }
    for (const entry of readdirSync(resolveInside(folder || ".", path), { withFileTypes: true })) {
      if (++visited > 200) { notes.push("File scan limited to 200 entries; remaining resources need manual review."); return; }
      if (entry.name.startsWith(".") || ["node_modules", "__pycache__"].includes(entry.name)) continue;
      const relative = folder ? `${folder}/${entry.name}` : entry.name, absolute = resolveInside(relative, path), stat = lstatSync(absolute);
      if (stat.isSymbolicLink()) { notes.push(`Link not scanned: ${relative}`); continue; }
      if (stat.isDirectory()) { scan(relative, depth + 1); continue; }
      const extension = extname(entry.name).toLowerCase(), script = [".py", ".sh", ".bash", ".ps1", ".js", ".mjs", ".cjs", ".cmd", ".bat"].includes(extension);
      if (script) { scripts.push(relative); required.add(extension === ".py" ? "python" : [".sh", ".bash"].includes(extension) ? "bash" : [".js", ".mjs", ".cjs"].includes(extension) ? "node" : "powershell"); }
      const manifest = /^(requirements[^/]*\.txt|pyproject\.toml|package\.json|environment\.ya?ml|uv\.lock)$/i.test(entry.name);
      if (!script && !manifest) continue;
      if (!stat.isFile() || stat.size > 65536 || (total += stat.size) > 1024 * 1024) { notes.push(`Not fully scanned: ${relative}`); continue; }
      const text = readFileSync(absolute, "utf8");
      if (extension === ".py") for (const match of text.matchAll(/^\s*(?:from\s+([A-Za-z_]\w*)|import\s+([A-Za-z_]\w*))/gm)) dependencies.push(`Python import: ${match[1] || match[2]}`);
      if (manifest) {
        if (entry.name === "package.json") { try { const json = JSON.parse(text); for (const [name, version] of Object.entries({ ...json.dependencies, ...json.devDependencies })) dependencies.push(`npm: ${name} ${String(version)}`); if (json.scripts) notes.push(`${relative} contains commands; none were run.`); } catch { notes.push(`Invalid manifest: ${relative}`); } }
        else dependencies.push(`${relative}: ${text.replace(/\r/g, "").split("\n").filter(line => line.trim() && !line.trim().startsWith("#")).slice(0, 30).join("\n").slice(0, 1800)}`);
      }
    }
  };
  scan("", 0);
  const runtimes = [...required].map(name => ({ name, path: name === "node" || name === "python" ? findDevelopmentExecutable(name) : name === "powershell" ? executable(["pwsh", "powershell"]) : executable(["bash"]) }));
  if (runtimes.some(runtime => !runtime.path)) { blocked = true; notes.push("A required runtime was not found. Ask the agent to prepare Python/Node.js using ensure_runtime, or configure other required tools, then recheck this skill."); }
  if (process.platform === "win32" && required.has("bash")) notes.push("run_command uses PowerShell. Bash instructions need an explicit bash executable and compatible Windows/WSL paths.");
  if (scripts.length || dependencies.length) notes.push("Static inspection only. Runtime versions and installed package versions have not been verified. Review scripts and dependencies before enabling; no packages or scripts were executed.");
  if (content.includes("${CLAUDE_") || /\$(?:ARGUMENTS|CLAUDE_PROJECT_DIR)\b/.test(content)) { blocked = true; notes.push("Claude-specific variable substitution is unsupported. Replace those placeholders with explicit paths/inputs."); }
  return { status: blocked ? "blocked" : notes.length || scripts.length ? "review-required" : "instructions-only", notes: [...new Set(notes)].slice(0, 30), scripts: scripts.slice(0, 100), dependencies: [...new Set(dependencies)].slice(0, 60), runtimes, tools };
}
