import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { editWorkspaceFile } from "../lib/tools/workspace.ts";
import { tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function workspace(content) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  writeFileSync(join(temp.path, "page.html"), content);
  return temp.path;
}

test("a multi-line edit written with \n lands in a file that uses \r\n", () => {
  // The model sees the file and still sends \n through the tool call; the edit was correct to the character and
  // failed on bytes nobody can see, then failed again the same way.
  const root = workspace("<div>\r\n  <p>one</p>\r\n  <p>two</p>\r\n</div>\r\n");
  const result = editWorkspaceFile("page.html", "  <p>one</p>\n  <p>two</p>", "  <p>only</p>", root);
  assert.equal(result.verified, true);
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), "<div>\r\n  <p>only</p>\r\n</div>\r\n");
});

test("the replacement takes the file's endings, so one block is not left in the other convention", () => {
  const root = workspace("a\r\nb\r\nc\r\n");
  editWorkspaceFile("page.html", "b", "x\ny", root);
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), "a\r\nx\r\ny\r\nc\r\n");
});

test("a file that uses \n is unaffected, and \r\n sent to it still matches", () => {
  const root = workspace("a\nb\nc\n");
  editWorkspaceFile("page.html", "a\r\nb", "z", root);
  assert.equal(readFileSync(join(root, "page.html"), "utf8"), "z\nc\n");
});

test("text that is genuinely absent still fails, and an ambiguous one still says so", () => {
  const root = workspace("a\r\nb\r\na\r\n");
  assert.throws(() => editWorkspaceFile("page.html", "nothing like this", "x", root), /was not found/);
  assert.throws(() => editWorkspaceFile("page.html", "a", "x", root), /more than once/);
});

test("sending both ways of finding the edit says how to repair the call", async () => {
  // The old message named the mistake and left the repair to be guessed; a run spent its remaining rounds
  // re-sending the same pair until the loop guard stopped it with the file half-edited.
  const { executeTool } = await import("../lib/tools/tools.ts");
  const { createConversation, closeDb } = await import("../lib/storage/db.ts");
  const root = workspace("a\r\nb\r\nc\r\n");
  const conversation = createConversation("Edit");
  await assert.rejects(() => executeTool("edit_file", { path: "page.html", old_text: "a", start_line: 1, end_line: 1, new_text: "z" },
    { conversationId: conversation.id, workspace: root }), /no old_text field at all/);
  closeDb();
});
