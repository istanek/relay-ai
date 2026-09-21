import test from "node:test";
import assert from "node:assert/strict";
import { withResearchBudget, withXResearchPass, researchBudgetInstruction } from "../lib/researchBudget.ts";

test("X passes reserve a shared bounded allowance across concurrent consultations", async () => {
  let sent = 0;
  await withResearchBudget(async () => {
    const results = await Promise.allSettled(Array.from({ length: 7 }, () => withResearchBudget(() => withXResearchPass(async () => { sent++; await Promise.resolve(); return "cited"; }))));
    assert.equal(sent, 4);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 4);
    for (const result of results.filter(result => result.status === "rejected")) assert.match(result.reason.message, /No further X request was sent/);
    assert.match(researchBudgetInstruction(), /0 of 4 passes remain/);
  });
  await withResearchBudget(() => withXResearchPass(async () => { sent++; }));
  assert.equal(sent, 5, "A separate user run has a fresh allowance");
});

test("one failed search allows narrowing, a successful result resets failures, two failures close research", async () => {
  let sent = 0;
  const fail = () => withXResearchPass(async () => { sent++; throw new Error("No cited evidence"); });
  await withResearchBudget(async () => {
    await assert.rejects(fail(), /No cited evidence/);
    await withXResearchPass(async () => { sent++; return "cited narrow result"; });
    await assert.rejects(fail(), /No cited evidence/);
    await assert.rejects(fail(), /No cited evidence/);
    await assert.rejects(fail(), /Two consecutive X research passes failed/);
    assert.equal(sent, 4);
  });
  await withResearchBudget(async () => {
    await assert.rejects(fail(), /No cited evidence/);
    await assert.rejects(fail(), /No cited evidence/);
    await assert.rejects(fail(), /Two consecutive X research passes failed/);
  });
  assert.equal(sent, 6);
});
