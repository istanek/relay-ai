import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { closeDb, createConversation } from "../lib/storage/db.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

/**
 * Review 2026-10-21: Gmail and Drive pictures were refused for a text-only model, but view_image still attached pixels.
 * The next turn sends them again and the provider refuses every request, so the chat stays broken.
 */
test("view_image refuses before reading pixels when the model reports no image input, and works when it takes images", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  mkdirSync(join(temp.path, "images"), { recursive: true });
  await sharp({ create: { width: 120, height: 60, channels: 3, background: "#345678" } }).png().toFile(join(temp.path, "images", "example.png"));
  let vision = false;
  const server = await fakeProvider((_body, response, _count, request) => response.end(JSON.stringify(request.url === "/props"
    ? { model_alias: "test-model", modalities: { vision } } : { data: [{ id: "test-model" }] })), { metadata: true });
  cleanups.push(() => server.close()); useProvider(server.url);
  const conversation = createConversation("Pictures");
  const context = { conversationId: conversation.id, workspace: temp.path, endpoint: "test", model: "test-model" };
  await assert.rejects(executeTool("view_image", { path: "images/example.png" }, context), /This model does not support images/);
  vision = true;
  // A new model context: the capability is not cached across a model change in this fixture.
  const outcome = await executeTool("view_image", { path: "images/example.png" }, { ...context, model: "test-model" });
  assert.equal(outcome.images.length, 1);
});
