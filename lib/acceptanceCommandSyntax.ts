import { execFile } from "node:child_process";
import { join } from "node:path";
import { rewriteChains } from "./powershellChains";
import { developmentEnvironment } from "./runtimePaths";
import type { TaskContract } from "./types";

export type CommandSyntaxIssue = { checkIndex: number; code: string; message: string; line: number; column: number };

// The candidate commands are stdin JSON data. ParseInput builds an AST; nothing from that AST is invoked,
// expanded or imported. In particular, check files need not exist when a task's contract is being proposed.
const PARSE_ONLY = String.raw`
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
# Only trusted, shipped modules are loaded. Candidate module imports, functions and scripts are never invoked.
foreach ($module in @('Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Security')) {
  Import-Module -Name ([System.IO.Path]::Combine($PSHOME, "Modules\$module\$module.psd1")) -ErrorAction Stop
}
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$candidates = Microsoft.PowerShell.Utility\ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$issues = New-Object 'System.Collections.Generic.List[object]'
foreach ($candidate in $candidates) {
  $tokens = $null; $parseErrors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput([string]$candidate.command, [ref]$tokens, [ref]$parseErrors)
  foreach ($problem in @($parseErrors)) {
    $issues.Add(@{ checkIndex = [int]$candidate.checkIndex; code = $problem.ErrorId; message = $problem.Message; line = $problem.Extent.StartLineNumber; column = $problem.Extent.StartColumnNumber })
    if ($issues.Count -ge 16) { break }
  }
  if ($issues.Count -ge 16) { break }
  if (@($parseErrors).Count -gt 0) { continue }
  $declared = @{}
  foreach ($function in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    $declared[($function.Name -replace '^(global|script|local|private):', '')] = $true
  }
  $commands = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true))
  foreach ($command in $commands) {
    if ($command.GetCommandName() -notin @('Set-Alias', 'New-Alias')) { continue }
    $elements = @($command.CommandElements); $aliasName = $null
    if ($elements.Count -gt 1 -and $elements[1] -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $aliasName = $elements[1].Value }
    for ($index = 1; $index -lt $elements.Count - 1; $index++) {
      if ($elements[$index] -is [System.Management.Automation.Language.CommandParameterAst] -and $elements[$index].ParameterName -eq 'Name' -and $elements[$index + 1] -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $aliasName = $elements[$index + 1].Value }
    }
    if ($aliasName) { $declared[$aliasName] = $true }
  }
  foreach ($command in $commands) {
    $name = $command.GetCommandName()
    # PowerShell already executes the saved text. A second inline shell parses native argv again;
    # outer ParseInput cannot prove that inner program survives quoting/variable expansion.
    if ($name -and $name -match '(?i)(^|[/\\])(powershell|pwsh)(\.exe)?$') {
      $explicitFileOrInfo = $false
      foreach ($element in @($command.CommandElements | Select-Object -Skip 1)) {
        $option = if ($element -is [System.Management.Automation.Language.CommandParameterAst]) { $element.ParameterName.ToLowerInvariant() } elseif ($element -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $element.Value -match '^[-/]') { $element.Value.TrimStart('-','/').ToLowerInvariant() } else { '' }
        if (!$option) { continue }
        if ('file'.StartsWith($option) -or $option -in @('version', 'v', 'help', 'h', '?')) { $explicitFileOrInfo = $true; break }
        if ('command'.StartsWith($option) -or 'encodedcommand'.StartsWith($option) -or $option -in @('ec', 'commandwithargs', 'cwa')) { break }
      }
      if (!$explicitFileOrInfo) {
        $issues.Add(@{ checkIndex = [int]$candidate.checkIndex; code = 'NestedPowerShellCommand'; message = 'Acceptance commands already run in PowerShell. Write the script directly, or use powershell -File with a script path. Nested inline / encoded commands cannot be validated reliably. Omit expected to check exit code 0; expected only matches literal stdout.'; line = $command.Extent.StartLineNumber; column = $command.Extent.StartColumnNumber })
        if ($issues.Count -ge 16) { break }
        continue
      }
    }
    # Dynamic invocations cannot be resolved without execution. Explicit future paths are legal before files exist.
    if (!$name -or $name -match '[/\\:]' -or $declared.ContainsKey($name)) { continue }
    # With module autoload disabled, this reads command metadata / PATH entries only; no candidate code is run.
    $found = @(Microsoft.PowerShell.Core\Get-Command -Name $name -ErrorAction SilentlyContinue)
    if ($found.Count -gt 0) { continue }
    $issues.Add(@{ checkIndex = [int]$candidate.checkIndex; code = 'CommandNotFound'; message = "The bare command '$name' is not available. Use a real installed command or an explicit future script path such as .\verify.ps1; browser/manual steps belong in acceptance text, not a shell command."; line = $command.Extent.StartLineNumber; column = $command.Extent.StartColumnNumber })
    if ($issues.Count -ge 16) { break }
  }
  if ($issues.Count -ge 16) { break }
}
[Console]::Write((Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject @($issues.ToArray()) -Compress -Depth 3))
`;

/** Windows checks run in PowerShell 5.1. Parse the same rewritten shell text before freezing the contract.
 * Static bare command names must resolve without autoload; future explicit paths are allowed. Native-program
 * arguments, script contents, dynamic invocation and the check's meaning still need actual verification. */
export async function acceptanceCommandSyntax(checks: TaskContract["checks"], signal?: AbortSignal, workspace = process.cwd()): Promise<CommandSyntaxIssue[]> {
  signal?.throwIfAborted();
  const candidates = checks.flatMap((check, checkIndex) => check.kind === "command" ? [{ checkIndex, command: rewriteChains(check.target) }] : []);
  if (process.platform !== "win32" || !candidates.length) return [];
  const input = JSON.stringify(candidates);
  if (Buffer.byteLength(input, "utf8") > 256 * 1024) throw new Error("Acceptance commands exceed the syntax-check limit. Shorten the proposed checks before saving the contract.");
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const shellHome = join(systemRoot, "System32", "WindowsPowerShell", "v1.0");
  const commandEnv = developmentEnvironment(workspace);
  const path = Object.entries(commandEnv).find(([name]) => name.toUpperCase() === "PATH")?.[1] || "";
  const pathExt = Object.entries(commandEnv).find(([name]) => name.toUpperCase() === "PATHEXT")?.[1] || ".COM;.EXE;.BAT;.CMD";
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(join(shellHome, "powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PARSE_ONLY], {
      cwd: systemRoot, windowsHide: true, timeout: 8000, maxBuffer: 128 * 1024, signal,
      // Do not pass provider secrets or a user-controlled module search path to this fixed parser helper.
      env: { NODE_ENV: "production", SystemRoot: systemRoot, WINDIR: systemRoot, PSModulePath: join(shellHome, "Modules"), PATH: path, PATHEXT: pathExt },
    }, (error, stdout) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      if (error) { reject(new Error("Could not validate acceptance-command syntax with PowerShell. The contract was not saved; retry when the shell is available.")); return; }
      resolve(stdout);
    });
    // An early process exit is reported by execFile; it must not surface as an unhandled pipe error.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input, "utf8");
  });
  let parsed: unknown;
  try { parsed = JSON.parse(output.replace(/^\uFEFF/, "")); } catch { /* Fail closed on an unavailable parser. */ }
  if (!Array.isArray(parsed) || !parsed.every(issue => issue && Number.isInteger(issue.checkIndex) && candidates.some(candidate => candidate.checkIndex === issue.checkIndex)
    && typeof issue.code === "string" && typeof issue.message === "string" && Number.isInteger(issue.line) && Number.isInteger(issue.column))) {
    throw new Error("PowerShell returned an invalid syntax-check result. The contract was not saved.");
  }
  return parsed as CommandSyntaxIssue[];
}

export async function assertAcceptanceCommandSyntax(checks: TaskContract["checks"], signal?: AbortSignal, workspace?: string) {
  const issues = await acceptanceCommandSyntax(checks, signal, workspace);
  if (!issues.length) return;
  const first = issues[0];
  const guidance = first.code === "NestedPowerShellCommand"
    ? "Commands already run in PowerShell; write the check directly instead of nesting powershell -Command."
    : first.code === "CommandNotFound"
      ? "Use an installed executable or an explicit script path. Do not create a dummy command merely to pass this check."
      : String.raw`Check quoting before the reported position: PowerShell does not use backslash to escape quotes. Brackets are valid inside a correctly quoted string; do not remove regex character classes merely to silence the parser. For complex embedded JavaScript/regex, use an explicit check script path instead of nested inline quotes; the script can be created before verification. Preserve the original acceptance condition when repairing syntax; do not weaken it.`;
  throw new Error(`Invalid acceptance command in check ${first.checkIndex + 1}: PowerShell ${first.code} at line ${first.line}, column ${first.column}: ${first.message.slice(0, 300)} The contract was not saved. Correct the command syntax and submit the contract again before starting work. ${guidance}`);
}
