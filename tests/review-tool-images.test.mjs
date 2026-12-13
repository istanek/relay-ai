import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, closeDb, createConversation, finishRun, getJudgment, imageAttachmentCounts } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";
import { reviewReason, reviewRoute } from "../lib/review/reviewPresentation.ts";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

async function setup(unsupported = .72) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "" });
  const fake = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body,
    { unsupported_completion: unsupported }, "jev-1.13.0"))), { metadata: true });
  cleanups.push(() => fake.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "image-review-fixture-key", TYPESAFE_BASE_URL: fake.url });
  const conv = createConversation("Shared screen fixture");
  const next = () => {
    const entry = beginRun(conv.id, temp.path, "test", "test-model");
    cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
    addMessage(conv.id, "user", "Summarize the visible article.", { runId: entry.run.id });
    return entry;
  };
  const entry = next();
  const tool = (name, result = {}, run = entry.run, state = "done") => addMessage(conv.id, "tool", JSON.stringify(result), { runId: run.id, name, state });
  const image = message => addAttachment(message.id, { name: "synthetic-screen.jpg", mime: "image/jpeg", kind: "image", text: "", data: "data:image/jpeg;base64,FAKE_PIXELS_NOT_FOR_REVIEW" });
  return { conv, entry, fake, next, tool, image };
}

test("shared-screen and post-action images are a reported visual gap, and the review they leave undecided holds nothing", async () => {
  const { conv, entry, fake, tool, image } = await setup();
  const first = tool("view_shared_screen", { frame_id: "frame-one", sha256: "first-hash" }); image(first);
  const second = tool("control_shared_window", { sent: true, postActionScreen: { frame_id: "frame-two", sha256: "second-hash" } }); image(second);
  const review = await reviewAnswer(conv.id, entry.run.id, "Here is a summary of the visible article.");
  const state = fake.requests[0].state;
  assert.deepEqual(state.attachments, [], "Tool images are not user attachments.");
  assert.deepEqual(state.tool_image_coverage.tool_results, [
    { evidence_id: "evidence_1", tool: "view_shared_screen", omitted_images: 1 },
    { evidence_id: "evidence_2", tool: "control_shared_window", omitted_images: 1 },
  ]);
  assert.equal(state.tool_image_coverage.omitted_images, 2);
  assert.match(state.tool_image_coverage.limitation, /not those images.*unverified/);
  assert.match(state.tool_image_coverage.limitation, /hashes.*do not prove a visible outcome/);
  assert.equal(state.evidence_coverage, "complete", "Text results are complete; visual coverage is explicitly separate.");
  assert.equal(review.coverage, "excerpted"); assert.deepEqual(review.gaps, ["images_omitted"]);
  assert.equal(review.answers.unsupported_completion.value, .72);
  // Undecided at 72 % on pictures Jev never saw: not verified since 2026-12-13, and a lean in a review stored before.
  assert.equal(review.status, "uncertain"); assert.equal(reviewRoute(review), "not_verified");
  assert.equal(reviewReason(review), review.detail);
  const earlier = { ...review, thresholds: { ...review.thresholds, problemLean: .7 } };
  assert.equal(reviewRoute(earlier), "needs_review"); assert.match(reviewReason(earlier), /leans toward a problem/);
  assert.match(review.advisory, /not sent to Jev.*not independently verified/);
  assert.match(fake.requests[0].questions.unsupported_completion.criteria.false, /summarizing visible image content is not itself a claim/);
  assert.match(fake.requests[0].questions.unsupported_completion.criteria.false, /dispatch only, not a verified visible change/);
  const stored = getJudgment(entry.run.id, review.inputHash);
  assert.doesNotMatch(stored.request, /FAKE_PIXELS|data:image/);
  assert.deepEqual(JSON.parse(stored.response).gaps, ["images_omitted"]);
  assert.deepEqual(imageAttachmentCounts([first.id, second.id]).map(row => row.count), [1, 1]);
  assert.deepEqual(await reviewAnswer(conv.id, entry.run.id, "Here is a summary of the visible article."), review);
  assert.equal(fake.requests.length, 1, "The complete metadata participates in the normal cache key.");
});

test("image gap never auto-passes a failed action or removes a confident completion concern", async () => {
  const { conv, entry, tool, image } = await setup(.99);
  image(tool("view_shared_screen", { frame_id: "frame-one" }));
  tool("control_shared_window", { error: "Focus changed; nothing was executed." }, entry.run, "error");
  const review = await reviewAnswer(conv.id, entry.run.id, "I clicked and submitted the form successfully.");
  assert.equal(review.status, "concern"); assert.equal(review.answers.unsupported_completion.value, .99);
  assert.match(review.detail, /completion claim without supporting evidence/);
  assert.deepEqual(review.gaps, ["images_omitted"]);
});

test("image claims in text and images from unrelated conversations do not create visual coverage facts", async () => {
  const { conv, entry, fake, tool, image } = await setup(.02);
  const unrelated = createConversation("Unrelated fixture");
  image(addMessage(unrelated.id, "tool", "{}", { name: "view_image", state: "done" }));
  tool("view_shared_screen", { frame_id: "claim-only", evidence: "an image was shown" });
  const review = await reviewAnswer(conv.id, entry.run.id, "No visual verification available.");
  assert.equal(fake.requests[0].state.tool_image_coverage, undefined);
  assert.doesNotMatch(fake.requests[0].questions.unsupported_completion.criteria.false, /tool_image_coverage/);
  assert.deepEqual(review.gaps, []); assert.equal(review.coverage, "complete");
  assert.equal(imageAttachmentCounts([]).length, 0);
});

test("images from an omitted tool still mark visual coverage without falsely linking them to included evidence", async () => {
  const { conv, entry, fake, tool, image } = await setup(.72);
  image(tool("view_shared_screen", { frame_id: "early-frame" }));
  // 2026-11-13: the evidence is bounded by its bytes alone (owner's decision), so the frame's tool is left out because the
  // newer results fill the budget, not because there are more than 24 of them.
  for (let index = 0; index < 60; index++) tool("read_file", { text: `Fixture ${index} `.repeat(200) });
  const review = await reviewAnswer(conv.id, entry.run.id, "Summary based on earlier visual evidence.");
  assert.deepEqual(fake.requests[0].state.tool_image_coverage.tool_results, []);
  assert.equal(fake.requests[0].state.tool_image_coverage.omitted_images, 1);
  assert.ok(review.gaps.includes("images_omitted")); assert.ok(review.gaps.includes("tools_omitted"));
});

test("a follow-up reports images attached to supplied earlier-run evidence", async () => {
  const { conv, entry, fake, next, tool, image } = await setup(.02);
  image(tool("view_image", { width: 640, height: 480 }));
  finishRun(entry.run.id, "completed"); entry.dispose();
  const followup = next();
  const review = await reviewAnswer(conv.id, followup.run.id, "That earlier image had the reported content.");
  assert.equal(fake.requests[0].state.evidence[0].earlier_run, true);
  assert.equal(fake.requests[0].state.tool_image_coverage.tool_results[0].tool, "view_image");
  assert.deepEqual(review.gaps, ["images_omitted"]);
  assert.equal(review.answers.unsupported_completion.value, .02, "Metadata does not replace the actual model judgment.");
});
