/** Reports contain only authored check descriptions and projected evidence, never raw transcripts. */
const escapeXml = value => String(value).replace(/[<>&"']/g, char => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char]);
const failed = row => [...(row.checks || []), ...(row.turns || []).flatMap(turn => turn.checks || [])].filter(check => !check.passed);
export function failureDescription(row) {
  return failed(row).map(check => check.label || check.kind + ": " + check.path).join("; ")
    || (row.failure ? row.failure + (row.phase ? " during " + row.phase : "") : "Worker or run did not satisfy the scenario.");
}
export function benchmarkJUnit(report) {
  const cases = report.results.map(row => {
    const failure = row.passed ? "" : '<failure message="' + escapeXml(failureDescription(row)) + '"/>';
    return '  <testcase classname="agent.' + report.suite + '" name="' + escapeXml(row.id + " #" + row.attempt)
      + '" time="' + (row.wallMs / 1000).toFixed(3) + '">' + failure + "</testcase>";
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="agent-' + report.suite + '" tests="' + report.results.length
    + '" failures="' + report.results.filter(row => !row.passed).length + '">\n' + cases.join("\n") + "\n</testsuite>\n";
}
export function benchmarkFailureMarkdown(results) {
  const failures = results.filter(row => !row.passed);
  if (!failures.length) return [];
  return ["", "## Failures", "", ...failures.flatMap(row => [
    "### " + row.id + " (attempt " + row.attempt + ")", "", failureDescription(row), "",
    ...failed(row).map(check => "- " + (check.label || check.kind + ": " + check.path)
      + ("actual" in check ? " — expected " + JSON.stringify(check.expected ?? { maximum: check.maximum }) + "; observed " + JSON.stringify(check.actual) : "")),
    "", "The JSON report contains the bounded event trace when available.", "",
  ])];
}

const known = value => value === null || value === undefined ? "unknown" : String(value);
/** One line of the Markdown report: what the run's thinking was set to and what it cost. */
export function thinkingLine(report) {
  const summary = report.summary, level = report.provider.reasoning ?? "off";
  const tokens = summary.reasoningTokens === null ? "no turn reported reasoning tokens"
    : `${summary.reasoningTokens} reasoning tokens reported by ${summary.turnsWithReasoningTokens} turns`;
  return `Reasoning: ${level}. Response limit: ${known(report.limits.maxTokens)} tokens. Thinking: ${tokens}; `
    + `${summary.thoughtBytes} bytes of thought recorded; ${summary.outputCutoffs} responses cut off at the limit.`;
}
/** A table of each turn's thinking, for a run with thinking on. Times are the app's own clock. */
export function thinkingTable(results) {
  const rows = results.flatMap(row => (row.turns ?? []).filter(turn => turn.thinking).map(turn => ({ row, turn, thinking: turn.thinking })));
  return ["", "## Thinking per turn", "",
    "| case | attempt | turn | level | reasoning tokens | largest request | thought bytes | first content ms | model ms | cut off |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(({ row, turn, thinking }) => [row.id, row.attempt, turn.turn, known(thinking.level), known(thinking.tokens), known(thinking.largest),
      thinking.thoughtBytes, known(thinking.firstContentMs), known(thinking.modelMs), known(thinking.cutoffs)].join(" | ")).map(line => `| ${line} |`)];
}
