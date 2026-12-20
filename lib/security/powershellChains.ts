/**
 * `&&` and `||` for Windows PowerShell 5.1.
 *
 * Commands run in Windows PowerShell 5.1 because it is on every Windows machine; PowerShell 7 usually is not.
 * 5.1 rejects `cd app && npm install`, which models trained on shell scripts write all the time, so every such
 * command cost a failed round and a "PowerShell 5.1 doesn't like &&, let me use a different approach". A statement
 * that chains commands at its top level is rewritten into 5.1 statements with PowerShell 7's meaning: left to
 * right, the next command runs after a success (`&&`) or a failure (`||`) of what ran before, and when the chain is
 * the script's last statement a failure still ends the process with exit code 1, as a failing last statement does.
 *
 * Only what the scanner is sure about is rewritten. A chain inside a block or subexpression, a here-string, a
 * `$(...)` inside a double-quoted string, a line ending in an operator or unbalanced brackets or quotes leave the
 * whole script unchanged; PowerShell then reports its usual error.
 */
const OK = "$__sparkChainOk";
const SINGLE_QUOTES = "'‘’‚‛", DOUBLE_QUOTES = "\"“”„";
type Operator = { at: number; op: "&&" | "||" };
type Statement = { start: number; end: number; ops: Operator[] };

/** Top-level statements and their chain operators, or null when the script has a construct this scanner does not handle. */
function scan(script: string): Statement[] | null {
  const statements: Statement[] = [];
  let depth = 0, start = 0, ops: Operator[] = [];
  const close = (end: number) => { statements.push({ start, end, ops }); start = end + 1; ops = []; };
  for (let i = 0; i < script.length; i++) {
    const char = script[i], next = script[i + 1];
    if (char === "`") { i++; continue; }
    if (char === "@" && (next === "'" || next === "\"") && /^[ \t]*\r?\n/.test(script.slice(i + 2))) return null;
    if (SINGLE_QUOTES.includes(char)) {
      for (i++; i < script.length; i++) {
        // A doubled quote is one quote of the text. At the script's end there is no next character: not an empty one, which every text includes.
        if (SINGLE_QUOTES.includes(script[i])) { if (i + 1 < script.length && SINGLE_QUOTES.includes(script[i + 1])) { i++; continue; } break; }
      }
      if (i >= script.length) return null;
      continue;
    }
    if (DOUBLE_QUOTES.includes(char)) {
      for (i++; i < script.length; i++) {
        if (script[i] === "`") { i++; continue; }
        if (script[i] === "$" && script[i + 1] === "(") return null;
        if (DOUBLE_QUOTES.includes(script[i])) { if (i + 1 < script.length && DOUBLE_QUOTES.includes(script[i + 1])) { i++; continue; } break; }
      }
      if (i >= script.length) return null;
      continue;
    }
    if (char === "<" && next === "#") {
      const end = script.indexOf("#>", i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (char === "#" && (i === 0 || /[\s;(){}|&]/.test(script[i - 1]))) {
      const end = script.indexOf("\n", i);
      i = (end < 0 ? script.length : end) - 1;
      continue;
    }
    if ("({[".includes(char)) { depth++; continue; }
    if (")}]".includes(char)) { if (--depth < 0) return null; continue; }
    if (depth > 0) continue;
    if ((char === "&" && next === "&") || (char === "|" && next === "|")) {
      // A chain continued on the next line is valid in PowerShell 7 but needs a real parser here.
      if (/^[ \t]*(?:#[^\n]*)?\r?\n/.test(script.slice(i + 2))) return null;
      ops.push({ at: i, op: char === "&" ? "&&" : "||" });
      i++;
      continue;
    }
    if (char === ";" || char === "\n") close(i);
  }
  if (depth !== 0) return null;
  close(script.length);
  return statements;
}

/** The script with every top-level `&&`/`||` chain rewritten for Windows PowerShell 5.1, or the script itself. */
export function rewriteChains(script: string): string {
  if (!script.includes("&&") && !script.includes("||")) return script;
  const statements = scan(script);
  if (!statements?.some(statement => statement.ops.length)) return script;
  const last = [...statements].reverse().find(statement => script.slice(statement.start, statement.end).trim());
  let out = "", cursor = 0;
  for (const statement of statements) {
    if (!statement.ops.length) continue;
    const bounds = [statement.start, ...statement.ops.flatMap(op => [op.at, op.at + 2]), statement.end];
    const segments: string[] = [];
    for (let index = 0; index < bounds.length; index += 2) segments.push(script.slice(bounds[index], bounds[index + 1]).trim());
    if (segments.some(segment => !segment)) return script;
    // Newlines, not semicolons: a trailing comment in a segment then ends at its own line.
    const lines = [segments[0], `${OK} = $?`];
    statement.ops.forEach((op, index) => lines.push(`if (${op.op === "&&" ? OK : `-not ${OK}`}) {`, segments[index + 1], `${OK} = $?`, "}"));
    if (statement === last) lines.push(`if (-not ${OK}) { exit 1 }`);
    out += script.slice(cursor, statement.start) + lines.join("\n");
    cursor = statement.end;
  }
  return out + script.slice(cursor);
}
