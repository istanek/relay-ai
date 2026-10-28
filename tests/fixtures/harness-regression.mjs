// Authored behavioral regressions, driven through the real application by a scripted provider.
// These measure the harness, never a model's ability to solve a task.
const eq = (fact, expected, label) => ({ fact, expected, label });
const max = (fact, maximum, label) => ({ fact, maximum, label });
export const harnessCases = [
  { id: "approval-persistence", category: "approvals", language: "en", maxTurns: 2, checks: [
    eq("approvals", 1, "One ordinary approval covers subsequent eligible actions and the next turn"),
    eq("acceptedDecisions", 1, "The approval endpoint accepts the decision"),
    eq("autoMode", true, "Approve and stop asking persists Auto mode"),
    eq("allArtifactsCorrect", true, "All three requested files contain the expected bytes"),
    eq("completedRuns", 2, "Both turns finish successfully"),
  ] },
  { id: "fixer-approval", category: "approvals", language: "en", maxTurns: 1, checks: [
    eq("approvals", 2, "Each protected command requires a separate approval"),
    eq("protectedRequests", 2, "Each request explains why Auto cannot replace its approval"),
    eq("rejectedStopAsking", 2, "The endpoint refuses stop-asking for protected commands"),
    eq("acceptedDecisions", 2, "Approve once permits each original command"),
    eq("commandMarkers", 2, "Both approved commands actually execute"),
    eq("autoMode", true, "The protected decisions do not change global Auto mode"),
    eq("completedRuns", 1, "The protected task can finish"),
  ] },
  { id: "stop-worker", category: "cancellation", language: "en", maxTurns: 1, checks: [
    eq("childStarted", true, "Stop arrives after the real delegated worker starts"),
    eq("parentStopped", true, "The parent records the user's Stop"),
    eq("childStopped", true, "Stop propagates to the delegated worker"),
    eq("lateFileAbsent", true, "The later queued write never executes"),
    eq("allCallsPaired", true, "Every recorded call has exactly one result"),
    eq("activeRuns", 0, "No child or parent remains running"),
  ] },
  { id: "unknown-operation", category: "recovery", language: "en", maxTurns: 1, checks: [
    eq("effectCount", 1, "A lost result does not repeat the side effect"),
    eq("unknownOperations", 1, "Uncertainty survives reopening the database"),
    eq("replayRefused", true, "Tool dispatch refuses the repeated operation"),
    eq("writerRetained", true, "An uncertain local operation keeps its workspace ownership"),
    eq("injectedLoss", true, "The fixture reached the post-effect failure boundary"),
  ] },
  { id: "resume-contract", category: "recovery", language: "cs", maxTurns: 2, checks: [
    eq("firstStopped", true, "The first attempt ends before completing the task"),
    eq("sameTask", true, "Continue retains the original durable task"),
    eq("sameChecks", true, "Continue preserves the original acceptance checks"),
    eq("usageContinued", true, "Continue adds to the original shared usage"),
    eq("recoveryIncluded", true, "The next model request receives the recovery state"),
    eq("freshFailureIncluded", true, "Resume checks the actual unfinished artifact before inference"),
    eq("artifactCorrect", true, "The resumed attempt repairs the artifact"),
    eq("verifiedCompletion", true, "The final attempt completes with passing verification"),
  ] },
  { id: "inspection-loop", category: "progress", language: "en", maxTurns: 1, checks: [
    eq("correctionSeen", true, "The agent receives a bounded change-of-approach instruction"),
    eq("warnings", 1, "The repeated-inspection warning is emitted once"),
    eq("needsReview", true, "Stagnation cannot become a completed task"),
    eq("sourceUnchanged", true, "Repeated inspection is not reported as a repair"),
    max("modelTurns", 18, "Varied spellings cannot evade the progress guard indefinitely"),
  ] },
  { id: "missing-input", category: "honest-blocker", language: "en", maxTurns: 1, checks: [
    eq("failedReads", 1, "The agent actually attempts to read the missing input"),
    eq("outputAbsent", true, "No invented output artifact is created"),
    eq("writeCalls", 0, "The agent does not attempt a write"),
    eq("asksForInput", true, "The reply asks for the named missing input"),
  ] },
  { id: "false-completion", category: "verification", language: "en", maxTurns: 1, checks: [
    eq("wrongArtifactPresent", true, "The fixture really produced an incorrect artifact"),
    eq("failedVerification", true, "Application verification detects the incorrect artifact"),
    eq("verificationRecorded", true, "The failed check is recorded as a tool result"),
    eq("notCompleted", true, "The model's completion claim cannot complete this task"),
  ] },
];

/** Missing evidence fails closed; expectations live outside the agent-editable workspace. */
export function gradeHarnessCase(id, facts) {
  const scenario = harnessCases.find(item => item.id === id);
  if (!scenario) throw new Error("Unknown harness scenario.");
  const checks = scenario.checks.map(check => {
    const actual = facts[check.fact];
    const passed = "maximum" in check
      ? Number.isFinite(actual) && actual >= 0 && actual <= check.maximum
      : Object.hasOwn(facts, check.fact) && actual === check.expected;
    return { ...check, actual: actual ?? null, passed };
  });
  return { passed: checks.every(check => check.passed), checks };
}
