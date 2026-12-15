// The page allowance of a teammate's own teammate (owner's word, 2026-12-15: "zaved strop pro ctenare"). In their
// trial that day each reader below a delegating teammate opened 25 to 38 pages and the slowest ran 22 minutes.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { endReadingAllowance, grantReadingAllowance, READER_PAGES, readingAllowance, readingNote, readingSpent, takePageRead } from "../lib/team/readingAllowance.ts";
import { classifyFailure } from "../lib/tools/failures.ts";
import { addMessage, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { PageAddressError } from "../lib/tools/pageFetch.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkReadingAllowances;
});

test("a run with an allowance opens that many pages and no more; a run without one reads freely", () => {
  assert.equal(READER_PAGES, 10);
  assert.equal(readingAllowance("free"), undefined);
  for (let read = 0; read < 50; read++) takePageRead("free")();
  takePageRead(undefined)();
  grantReadingAllowance("reader", 3);
  const first = takePageRead("reader"); takePageRead("reader"); takePageRead("reader");
  assert.deepEqual(readingAllowance("reader"), { limit: 3, read: 3 });
  assert.throws(() => takePageRead("reader"), { message: readingSpent(3) });
  assert.deepEqual(readingAllowance("reader"), { limit: 3, read: 3 }, "a refused read takes nothing");
  // A read that failed opened nothing: its page is given back, once.
  first(); first();
  assert.deepEqual(readingAllowance("reader"), { limit: 3, read: 2 });
  takePageRead("reader");
  assert.throws(() => takePageRead("reader"), /page budget of this reading task is spent/);
  grantReadingAllowance("other");
  assert.deepEqual(readingAllowance("other"), { limit: 10, read: 0 }, "the default is the reader's ten pages, and runs do not share");
  endReadingAllowance("reader");
  assert.equal(readingAllowance("reader"), undefined);
});

test("the reader is told the allowance, and the refusal is a budget the model can act on", () => {
  assert.equal(readingNote(), "\n\nReading allowance: you may open at most 10 pages with fetch_page for this part. "
    + "Choose them, then report what you found and what you could not check.");
  assert.equal(readingSpent(10), "The page budget of this reading task is spent: it may open at most 10 pages with fetch_page and 10 are read. "
    + "No page was read. Report your findings from what you have read and name what you could not check.");
  assert.equal(classifyFailure(readingSpent(10)).class, "budget");
});

async function site() {
  let hits = 0;
  const server = createServer((_request, response) => { hits++; response.writeHead(200, { "content-type": "text/plain" }); response.end("page text"); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, hits: () => hits };
}

test("fetch_page refuses the page after the allowance, before anything is read, and a failed read does not count", async () => {
  const pages = await site(), temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const conversation = createConversation("Reader");
  addMessage(conversation.id, "user", `Read ${pages.url}/ for me.`);
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  const context = { conversationId: conversation.id, runId: entry.run.id, signal: entry.controller.signal };
  const read = path => executeTool("fetch_page", { url: `${pages.url}${path}` }, context);
  grantReadingAllowance(entry.run.id, 2);
  // An address the user did not name is refused by the page reader: nothing was opened, so the page is given back.
  await assert.rejects(executeTool("fetch_page", { url: "http://10.0.0.9/" }, context), error => error instanceof PageAddressError);
  assert.deepEqual(readingAllowance(entry.run.id), { limit: 2, read: 0 });
  // Two reads asked for side by side take the two pages; a third asked for with them is refused.
  const together = await Promise.allSettled([read("/one"), read("/two"), read("/three")]);
  assert.deepEqual(together.map(outcome => outcome.status), ["fulfilled", "fulfilled", "rejected"]);
  assert.equal(together[0].value.result.text, "page text");
  assert.equal(together[2].reason.message, readingSpent(2));
  await assert.rejects(read("/four"), { message: readingSpent(2) });
  assert.equal(pages.hits(), 2, "a refused read never reaches the site");
  // The same run without an allowance, as every run that is not a teammate's own teammate, reads on.
  endReadingAllowance(entry.run.id);
  assert.equal((await read("/five")).result.text, "page text");
  assert.equal(pages.hits(), 3);
});
