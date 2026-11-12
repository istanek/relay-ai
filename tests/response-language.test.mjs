import test from "node:test";
import assert from "node:assert/strict";
import { detectLanguage, responseLanguage } from "../lib/prompt/responseLanguage.ts";
import { responseLanguageReminder } from "../lib/prompt/prompts.ts";
import { CONTINUE_PROMPT, isContinuePrompt } from "../lib/agent/continuePrompt.ts";
import { continuationBrief } from "../lib/review/reviewPresentation.ts";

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
  // Diacritics still identify short Czech requests with few marker words.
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

test("quoted examples do not override the language of the surrounding request", () => {
  const sample = "Příliš žluťoučký kůň";
  for (const [open, close] of [['"', '"'], ["“", "”"], ["„", "“"], ["'", "'"], ["‘", "’"]]) {
    assert.equal(code(`Please preserve the text ${open}${sample}${close} and check the result.`), "en");
    assert.equal(code(`Translate ${open}${sample}${close}`), null, "do not guess from the quoted passage when the surrounding request is ambiguous");
    assert.equal(code(`${open}můžeš mi to prosím opravit${close}`), "cs", "an entirely quoted request still counts");
    assert.equal(code(`${open}Please check this for me${close}`), "en");
  }
  assert.equal(code('Prosím přelož "Please check this and tell me what you think of the result."'), "cs");
  assert.equal(code('prosim preloz tohle "Please check this and tell me what you think of the result."'), "cs");
  assert.equal(code('Můžeš mi prosím vysvětlit tento text?\n> Please check this and tell me what you think of the result.'), "cs");
  assert.equal(code('Please explain this text:\n> Můžeš mi prosím poradit, co mám dělat?'), "en");
  assert.equal(code('Please preserve Příliš žluťoučký kůň and check the result.'), "en", "dominant English prose also survives an unquoted Czech sample");
  assert.equal(code("Please don't change the title. It's already correct."), "en", "apostrophes in contractions are not quote boundaries");
  assert.equal(code("díky"), "cs");
});

test("the English dashboard request containing a Czech sample stays English through Continue", () => {
  const request = "Build a small, polished project dashboard using the conventions saved in Shared project knowledge. Retrieve the project name and accent color from that knowledge rather than asking me to repeat them.\n\nKeep Spark as coordinator. Delegate implementation to Mia if available, then have Spark independently review the actual result. Report unavailable collaboration features accurately.\n\nCreate index.html and logo.svg in the selected workspace. Use plain HTML, CSS, and JavaScript without external dependencies.\n\nRequirements:\n1. Display the saved project name, accent color, and the SVG logo.\n2. Include six sample tasks, with controls to add tasks, mark them complete, and filter by All, Active, or Completed.\n3. Preserve tasks after a page reload using localStorage.\n4. Validate empty task titles and display a clear error next to the input.\n5. Support keyboard navigation, visible focus, and both narrow and desktop layouts.\n6. Preserve accented text correctly, including “Příliš žluťoučký kůň”.\n7. Include a small animated WebGL decoration with a Pause/Resume control. If WebGL is unavailable, show a clear fallback without breaking the dashboard.\n\nBefore modifying files, establish acceptance criteria. After implementation, inspect the actual files and rendered page. Verify visible elements, SVG loading, task interactions, persistence, and the WebGL rendering/animation where supported. Distinguish automated checks from manual observations and anything not tested.\n\nFix concrete problems found during review, then repeat the affected checks against the final files. If Jev review is configured, accurately report its outcome and any resulting revision; otherwise mark it unavailable.\n\nProvide the finished website through the app’s Website/Open action if supported. Finish with a concise table of requirements, PASS/FAIL/NOT TESTED, and the evidence for each result.\n\nUse real files and tool results as evidence. Do not treat another agent’s success message or a review score as proof that a feature works.";
  assert.equal(code(request), "en");
  assert.equal(responseLanguage(["můžeš mi to prosím opravit", request])?.code, "en");
  assert.equal(responseLanguage([request, CONTINUE_PROMPT])?.code, "en");
  assert.match(responseLanguageReminder(responseLanguage([request])), /write all user-facing prose in English/);
});
