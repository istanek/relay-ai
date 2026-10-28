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
