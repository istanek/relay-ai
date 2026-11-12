import test from "node:test";
import assert from "node:assert/strict";
import { googleResponseError } from "../lib/integrations/googleWorkspaceErrors.ts";
import { createGoogleToolRunner } from "../lib/integrations/googleWorkspaceTools.ts";

test("disabled Google APIs give the exact setup action without forwarding Google response details", async () => {
  for (const reason of ["SERVICE_DISABLED", "accessNotConfigured"]) {
    const response = Response.json({ error: { message: "Private project 123 and user@example.test", details: [{ reason, metadata: { consumer: "projects/123", activationUrl: "https://example.test/private" } }] } }, { status: 403 });
    const message = await googleResponseError("gmail", response);
    assert.match(message, /^Gmail API is disabled/);
    assert.match(message, /Enable Gmail API.*API Library/);
    assert.doesNotMatch(message, /123|example|Private|https:/);
  }
});

test("ordinary access denial, malformed and oversized errors are not misreported as disabled APIs", async () => {
  for (const body of ['{"error":{"details":[{"reason":"PERMISSION_DENIED"}]}}', "not json", "x".repeat(32769)]) {
    const message = await googleResponseError("drive", new Response(body, { status: 403 }));
    assert.match(message, /Google Drive returned HTTP 403/);
    assert.doesNotMatch(message, /API is disabled/);
  }
  let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(32769)); }, cancel() { cancelled = true; } });
  await googleResponseError("gmail", new Response(stream, { status: 403 }));
  assert.equal(cancelled, true);
});

test("Google tool dispatch surfaces a disabled API reason safely", async () => {
  const run = createGoogleToolRunner({ account: () => ({ email: "fixture@example.test", calendarIds: ["primary"] }), request: async () => Response.json({ error: { errors: [{ reason: "accessNotConfigured" }], message: "Do not forward private response content" } }, { status: 403 }) });
  await assert.rejects(run("drive_search", { account_id: "account", query: "fixture", limit: 1 }), error => {
    assert.match(error.message, /^Google Drive API is disabled/);
    assert.doesNotMatch(error.message, /private response|fixture@example/);
    return true;
  });
});
