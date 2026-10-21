import test from "node:test";
import assert from "node:assert/strict";
import { detectLanguage, responseLanguage } from "../lib/responseLanguage.ts";
import { responseLanguageReminder } from "../lib/prompts.ts";
import { CONTINUE_PROMPT, isContinuePrompt } from "../lib/continuePrompt.ts";
import { continuationBrief } from "../lib/reviewPresentation.ts";

const code = text => detectLanguage(text)?.code ?? null;

test("pasted terminal evidence keeps Czech, but surrounding language changes still work", () => {
  const history = ["muzes mi prosim opravit instalaci"];
  const transcript = "PS C:\\Users\\tester> python --version\npython : The term 'python' is not recognized as the name of a cmdlet, function, script file, or operable program.\nCheck the spelling of the name and try again.";
  assert.equal(code(transcript), null);
  assert.equal(responseLanguage([...history, transcript])?.code, "cs");
  assert.equal(responseLanguage([...history, "npm ERR! This is not supported by the current installation\nnpm ERR! Try again with the correct version"])?.code, "cs");
  assert.equal(responseLanguage([...history, `${transcript}\n\nPlease explain this in English.`])?.code, "en");
  assert.equal(responseLanguage([...history, `\u0060\u0060\u0060powershell\n${transcript}\n\u0060\u0060\u0060\nPlease explain this in English.`])?.code, "en");
});

test("a message in either language is read for what it is, with or without diacritics", () => {
  assert.equal(code("can you check draw_generator project and tell me if there is anything we could improve?"), "en");
  assert.equal(code("muzes se podivat na ten projekt a rict mi jestli je tam neco co bychom mohli zlepsit?"), "cs");
  assert.equal(code("můžeš mi to prosím opravit"), "cs");
  // One diacritic is decisive; a short Czech line has few marker words.
  assert.equal(code("díky"), "cs");
});

test("the three-word turn that caused this: yes, go ahead is English", () => {
  // The reported failure: a long English request answered in English, then "yes, go ahead" answered
  // in Czech. The instruction was right and the model outvoted it, so the language is read here now.
  assert.equal(code("yes, go ahead"), "en");
  assert.equal(code("ano, jed na to"), "cs");
});

test("words that mean something in both languages never decide a short message", () => {
  // "a", "to", "do", "by", "on", "no", "i" and "me" are in neither list: one of them in a short
  // message would otherwise settle it the wrong way.
  for (const ambiguous of ["a to", "do i", "no on", "by me"]) assert.equal(code(ambiguous), null, ambiguous);
});

test("code, paths and links are not a language choice", () => {
  assert.equal(code("```\nif (this.is && that.were) { return the.only.thing(); }\n```"), null);
  assert.equal(code("C:/Users/me/there/is/that/the/with/what"), null);
  assert.equal(code("https://example.com/what/is/this/and/that/the/there"), null);
  // Prose around a code block still counts.
  assert.equal(code("prosim oprav tohle, nejde mi to:\n```\nconst x = 1;\n```"), "cs");
});

test("a message that says nothing keeps the language the user was already speaking", () => {
  assert.equal(responseLanguage(["can you check this and tell me what is wrong with it", "ok"])?.code, "en");
  assert.equal(responseLanguage(["muzes se na to prosim podivat a rict mi co je spatne", "ok"])?.code, "cs");
  // The newest message that says anything wins, so a switch takes effect at once.
  assert.equal(responseLanguage(["muzes se na to prosim podivat a rict mi co je spatne", "yes, go ahead"])?.code, "en");
  assert.equal(responseLanguage([])?.code, undefined);
  assert.equal(responseLanguage(["ok", "42"]), null);
});

test("the reminder names the language, and falls back to the old wording when it cannot", () => {
  assert.match(responseLanguageReminder({ name: "English" }), /write all user-facing prose in English/);
  assert.match(responseLanguageReminder({ name: "Czech" }), /write all user-facing prose in Czech/);
  assert.doesNotMatch(responseLanguageReminder({ name: "English" }), /match the language of the latest user-authored request/, "a named language is not also left to the model");
  // Unknown is the behaviour this replaced: ask the model, never guess a language at it.
  assert.match(responseLanguageReminder(null), /match the language of the latest user-authored request/);
  assert.match(responseLanguageReminder(), /match the language of the latest user-authored request/);
});

test("Continue's own English sentence does not switch a Czech chat to English", () => {
  // The audit's reproduction (2026-10-21): with the Continue row this returned en, without it cs.
  const czech = "Můžeš mi prosím shrnout tu stránku?";
  assert.equal(responseLanguage([czech, CONTINUE_PROMPT])?.code, "cs");
  const brief = continuationBrief({ status: "concern", detail: "The answer claims the file was written; no write appears in the evidence.", model: "jev", probabilities: {}, coverage: "complete", inputHash: "x", ms: 1, usage: null });
  assert.ok(isContinuePrompt(brief), "the reviewer's brief is Continue's sentence too");
  assert.equal(responseLanguage([czech, brief])?.code, "cs");
  assert.equal(responseLanguage([czech, CONTINUE_PROMPT, "ok"])?.code, "cs", "nor does it count in the history of a later turn");
  assert.equal(responseLanguage(["Please summarise this page for me.", CONTINUE_PROMPT])?.code, "en");
  assert.equal(responseLanguage([czech, CONTINUE_PROMPT, "Now answer in English, please."])?.code, "en", "the user's own English still decides");
  assert.equal(isContinuePrompt("Continue the previous task from its current state."), false, "only the app's exact sentences are passed over");
});
