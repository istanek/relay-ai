import test from "node:test";
import assert from "node:assert/strict";
import { invalidCheckerReason } from "../lib/review/verificationFailure.ts";

const result = (target, stderr, passed = false) => ({ passed, results: [{ passed, check: { kind: "command", target, description: "Check UI" }, evidence: { stderr } }] });
const missing = "browser-based : The term 'browser-based' is not recognized\n + FullyQualifiedErrorId : CommandNotFoundException";
test("only an attributed missing bare checker is terminal, not errors in an executable application or test", () => {
  assert.match(invalidCheckerReason(result("browser-based manual verification steps", missing)), /Check UI/);
  for (const command of ["node check.js", ".\\check.ps1", "powershell -File .\\app.ps1", "& $checker", "Write-Output ready; browser-based manual verification steps"]) {
    assert.equal(invalidCheckerReason(result(command, missing)), null, command);
    assert.equal(invalidCheckerReason(result(command, "At app.ps1:2\n + FullyQualifiedErrorId : MissingEndCurlyBrace")), null, command);
  }
  assert.equal(invalidCheckerReason(result("browser-based manual verification steps", missing, true)), null);
  assert.equal(invalidCheckerReason(result("node check.js", "AssertionError: expected 1, got 0")), null);
});

test("harness preflight rejection is terminal without interpreting arbitrary script stderr as policy", () => {
  const verification = result("powershell -Command unsafe-quoting", "");
  verification.results[0].evidence = { invalidAcceptanceCommand: { code: "NestedPowerShell", message: "Use direct PowerShell" } };
  assert.match(invalidCheckerReason(verification), /Use direct PowerShell/);
  verification.results[0].passed = true;
  assert.equal(invalidCheckerReason(verification), null);
});
