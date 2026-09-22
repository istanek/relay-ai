import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleToolRunner, googleToolDefinitions, googleToolService } from "../lib/googleWorkspaceTools.ts";

const account = { email: "reader@example.test", calendarIds: ["primary", "team@example.test"] };
const encode = value => Buffer.from(value).toString("base64url");
const plain = value => ({ mimeType: "text/plain", body: { data: encode(value) } });
const dates = { time_min: "2026-09-21T00:00:00+02:00", time_max: "2026-09-22T00:00:00+02:00" };
function setup(handler, connected = account) {
  const calls = [];
  const run = createGoogleToolRunner({ account: () => connected, request: async (id, address, init) => {
    const url = new URL(address); calls.push({ id, url, init });
    assert.equal(id, "account-1"); assert.equal(init.method, "GET"); assert.ok(init.signal instanceof AbortSignal);
    const value = await handler(url, calls.length, init);
    return value instanceof Response ? value : Response.json(value);
  } });
  return { calls, run: (name, args = {}, signal) => run(name, { account_id: "account-1", ...args }, signal) };
}

test("Google tool catalog is read-only and rejects unknown tools and arguments before transport", async () => {
  assert.deepEqual(googleToolDefinitions.map(tool => tool.function.name), ["gmail_search", "gmail_read_messages", "gmail_read_thread", "drive_search", "drive_read_document", "calendar_list_calendars", "calendar_list_events"]);
  assert.equal(googleToolService("gmail_search"), "gmail"); assert.equal(googleToolService("constructor"), undefined);
  const { run, calls } = setup(() => { throw new Error("Unexpected network request"); });
  await assert.rejects(run("gmail_search", { query: "test", url: "https://evil.test" }), /Unknown.*argument/);
  await assert.rejects(run("gmail_search", { query: "test", limit: 21 }), /integer/);
  await assert.rejects(run("gmail_search", { query: "test", limit: "5" }), /integer/);
  await assert.rejects(run("gmail_search", { query: "test\nother" }), /control characters/);
  await assert.rejects(run("gmail_read_thread", { thread_id: "../../messages" }), /resource ID/);
  await assert.rejects(run("drive_read_document", { file_id: "one?alt=media" }), /resource ID/);
  await assert.rejects(run("gmail_send", { query: "test" }), /Unknown/);
  assert.equal(calls.length, 0);
});

test("Gmail search fetches only requested metadata and preserves opaque pagination", async () => {
  const { run, calls } = setup((url, call) => call === 1
    ? { messages: [{ id: "m1" }, { id: "m2" }], nextPageToken: "next+/=", resultSizeEstimate: 9 }
    : { id: "m1", threadId: "t1", payload: { headers: [{ name: "Subject", value: `=?UTF-8?B?${Buffer.from("Článek").toString("base64")}?=` }, { name: "From", value: "Sender <sender@example.test>" }] } });
  const { result } = await run("gmail_search", { query: "is:unread", limit: 1, page_token: "previous+/=" });
  assert.equal(calls.length, 2); assert.equal(calls[0].url.searchParams.get("pageToken"), "previous+/=");
  assert.equal(calls[0].url.searchParams.get("q"), "is:unread");
  assert.equal(calls[1].url.searchParams.get("format"), "metadata");
  assert.deepEqual(calls[1].url.searchParams.getAll("metadataHeaders"), ["Subject", "From", "To", "Date"]);
  assert.equal(result.messages[0].subject, "Článek"); assert.equal(result.nextPageToken, "next+/=");
  assert.match(result.messages[0].url, /authuser=reader%40example.test#all\/t1$/);
});

test("Gmail thread reads inline plain MIME, bounds content and never downloads attachments", async () => {
  const message = { id: "m1", threadId: "t1", payload: { mimeType: "multipart/mixed", parts: [
    { mimeType: "multipart/alternative", parts: [plain("Plain body čau"), { mimeType: "text/html", body: { data: encode("<p>Duplicate HTML</p>") } }] },
    { filename: "private.pdf", mimeType: "application/pdf", body: { attachmentId: "attachment-one" } },
  ] } };
  const { run, calls } = setup(() => ({ messages: [message, { id: "m2", threadId: "t1", payload: plain("a".repeat(20_000)) }] }));
  const { result } = await run("gmail_read_thread", { thread_id: "t1" });
  assert.equal(calls.length, 1); assert.equal(calls[0].url.searchParams.get("format"), "full");
  assert.equal(result.messages[0].text, "Plain body čau"); assert.deepEqual(result.messages[0].attachments, ["private.pdf"]);
  assert.equal(result.messages[1].text.length, 12_000); assert.equal(result.truncated, true);
  assert.match(result.attachmentNote, /not fetched/);
});

test("Gmail completeness uses the cursor and exact query, never an approximate count", async () => {
  const { run } = setup((_url, call) => call === 1 ? { messages: [{ id: 'm1' }], resultSizeEstimate: 201 } : { id: 'm1', threadId: 't1', labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] });
  const { result } = await run('gmail_search', { query: 'newer_than:12h' });
  assert.equal(result.query, 'newer_than:12h'); assert.equal(result.searchComplete, true);
  assert.equal(result.hasMore, false); assert.equal(result.pageComplete, true);
  assert.equal(result.resultSizeEstimate, 201); assert.equal(result.resultSizeEstimateIsApproximate, true);
  assert.deepEqual(result.messages[0].categories, ['promotions']);
  const malformed = setup(() => ({ messages: [], nextPageToken: 'x'.repeat(2050) }));
  const next = (await malformed.run('gmail_search', { query: 'x' })).result;
  assert.equal(next.nextPageToken, null); assert.equal(next.hasMore, true); assert.equal(next.searchComplete, false);
});

test("Gmail converts exact zoned times without asking the model to calculate epochs", async () => {
  const { run, calls } = setup(() => ({ messages: [] }));
  const parameters = { time_min: '2026-09-21T20:00:00+02:00', time_max: '2026-09-22T08:00:00+02:00' };
  const { result } = await run('gmail_search', parameters);
  assert.equal(calls[0].url.searchParams.get('q'), 'after:1790013600 before:1790056800');
  assert.deepEqual(result.timeWindow, { start: '2026-09-21T18:00:00.000Z', end: '2026-09-22T06:00:00.000Z' });
  await run('gmail_search', { ...parameters, page_token: 'next', query: 'is:unread' });
  assert.equal(calls[1].url.searchParams.get('q'), 'is:unread after:1790013600 before:1790056800');
  assert.equal(calls[1].url.searchParams.get('pageToken'), 'next');
  for (const bad of [{}, { time_min: parameters.time_min }, { ...parameters, time_max: 'yesterday' }, { ...parameters, time_max: parameters.time_min }, { ...parameters, query: 'after:1780013600' }, { ...parameters, query: '-after:1780013600' }, { ...parameters, time_min: '2026-09-21T18:00:00.123Z' }]) {
    await assert.rejects(run('gmail_search', bad), /query|time|RFC3339|range|date operators/);
  }
  assert.equal(calls.length, 2);
  await run('gmail_search', { time_min: '2026-09-21T18:00:00.000Z', time_max: '2026-09-22T06:00:00.000Z' });
  assert.equal(calls[2].url.searchParams.get('q'), 'after:1790013600 before:1790056800');
});

test("Gmail selected-message batch validates every ID before transport and bounds bodies", async () => {
  const { run, calls } = setup(url => ({ id: url.pathname.split('/').pop(), threadId: 't1', payload: plain('body '.repeat(1000)) }));
  for (const message_ids of [[], ['m1', 'm1'], ['m1', '../private'], Array(11).fill('m1'), 'm1', ['m1', 2]]) {
    await assert.rejects(run('gmail_read_messages', { message_ids }), /message IDs|resource ID/);
  }
  assert.equal(calls.length, 0);
  const { result } = await run('gmail_read_messages', { message_ids: ['m1', 'm2'] });
  assert.deepEqual(result.messages.map(row => row.id), ['m1', 'm2']);
  assert.equal(result.returnedMessages, 2); assert.equal(result.truncated, true);
  assert.ok(result.messages.every(row => row.text.length === 3000 && row.truncated));
  assert.equal(calls.length, 2); assert.ok(calls.every(call => call.url.searchParams.get('format') === 'full'));
});

test("Gmail batch cancellation prevents subsequent reads", async () => {
  const controller = new AbortController();
  const { run, calls } = setup(() => { controller.abort(); return { id: 'm1', payload: plain('body') }; });
  await assert.rejects(run('gmail_read_messages', { message_ids: ['m1', 'm2'] }, controller.signal), /abort/i);
  assert.equal(calls.length, 1);
});

test("Gmail HTML fallback produces text without scripts, trackers or remote requests", async () => {
  const { run, calls } = setup(() => ({ messages: [{ id: "m1", payload: { mimeType: "text/html", body: { data: encode('<style>hidden</style><script>privateToken()</script><p>Hello &amp; čau &#128512;</p><img src="https://tracker.test/private"><p>Next</p>') } } }] }));
  const { result } = await run("gmail_read_thread", { thread_id: "t1" });
  assert.equal(result.messages[0].htmlFallback, true); assert.equal(result.messages[0].text, "Hello & čau 😀\nNext");
  assert.equal(calls.length, 1); assert.doesNotMatch(result.messages[0].text, /hidden|privateToken|tracker/);
});

test("Gmail body parts stored as attachments report incomplete text without silently fetching", async () => {
  const { run, calls } = setup(() => ({ messages: [{ id: "m1", payload: { mimeType: "text/plain", body: { attachmentId: "large-body" } } }] }));
  const { result } = await run("gmail_read_thread", { thread_id: "t1" });
  assert.equal(result.messages[0].unavailableBody, true); assert.equal(result.truncated, true); assert.equal(calls.length, 1);
});

test("Drive search escapes literal apostrophes and backslashes instead of accepting query expressions", async () => {
  const { run, calls } = setup(() => ({ files: [{ id: "doc-1", name: "Plan", mimeType: "application/vnd.google-apps.document", webViewLink: "javascript:alert(1)" }], nextPageToken: "more", incompleteSearch: true }));
  const { result } = await run("drive_search", { query: "team's \\ plan", limit: 5, page_token: "old" });
  assert.equal(calls[0].url.searchParams.get("q"), "trashed = false and (name contains 'team\\'s \\\\ plan' or fullText contains 'team\\'s \\\\ plan')");
  assert.equal(calls[0].url.searchParams.get("pageSize"), "5"); assert.equal(calls[0].url.searchParams.get("pageToken"), "old");
  assert.equal(result.files[0].url, "https://drive.google.com/file/d/doc-1/view");
  assert.equal(result.nextPageToken, "more"); assert.equal(result.incompleteSearch, true);
});

test("Drive reads native Docs through text export and uploaded text through media", async () => {
  for (const [mimeType, native] of [["application/vnd.google-apps.document", true], ["text/plain", false]]) {
    const { run, calls } = setup((_url, call) => call === 1 ? { id: "doc-1", name: "Plan", mimeType } : new Response("Meeting notes čau", { headers: { "content-type": "text/plain" } }));
    const { result } = await run("drive_read_document", { file_id: "doc-1" });
    assert.equal(result.text, "Meeting notes čau"); assert.equal(result.truncated, false);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url.pathname, `/drive/v3/files/doc-1${native ? "/export" : ""}`);
    assert.equal(calls[1].url.searchParams.get(native ? "mimeType" : "alt"), native ? "text/plain" : "media");
  }
});

test("Drive search preserves native Google Docs source links", async () => {
  const { run } = setup(() => ({ files: [{ id: "doc-1", webViewLink: "https://docs.google.com/document/d/doc-1/edit" }] }));
  const { result } = await run("drive_search", { query: "plan" });
  assert.equal(result.files[0].url, "https://docs.google.com/document/d/doc-1/edit");
});

test("Drive refuses unsupported binary formats and disabled exports without fetching bytes", async () => {
  for (const mimeType of ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.google-apps.spreadsheet", "application/vnd.google-apps.shortcut"]) {
    const { run, calls } = setup(() => ({ name: "Private", mimeType }));
    await assert.rejects(run("drive_read_document", { file_id: "doc-1" }), /not supported yet/); assert.equal(calls.length, 1);
  }
  const { run, calls } = setup(() => ({ mimeType: "application/vnd.google-apps.document", capabilities: { canDownload: false } }));
  await assert.rejects(run("drive_read_document", { file_id: "doc-1" }), /disabled/); assert.equal(calls.length, 1);
});

test("Drive text streaming stops at the byte budget and clearly marks truncation", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(100_000).fill(65)); }, cancel() { cancelled = true; } });
  const { run } = setup((_url, call) => call === 1 ? { mimeType: "text/plain", name: "Long" } : new Response(stream, { headers: { "content-type": "text/plain" } }));
  const { result } = await run("drive_read_document", { file_id: "doc-1" });
  assert.equal(cancelled, true); assert.equal(result.truncated, true); assert.equal(result.text.length, 60_000);
});

test("JSON size limits cancel oversized responses without parsing private body content", async () => {
  let cancelled = false;
  const { run } = setup(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); }, cancel() { cancelled = true; } })));
  await assert.rejects(run("gmail_search", { query: "x" }), /safe size limit/); assert.equal(cancelled, true);
});

test("Calendar rejects unselected calendars and invalid or excessive time ranges before a request", async () => {
  const { run, calls } = setup(() => { throw new Error("Unexpected request"); });
  await assert.rejects(run("calendar_list_events", { ...dates, calendar_id: "other@example.test" }), /not enabled/);
  for (const extra of [{ time_min: "2026-09-21T00:00:00" }, { time_min: "2026-02-30T00:00:00Z" }, { time_min: "2026-09-21T25:00:00Z" }, { time_min: "2026-09-22T00:00:00+02:00" }, { time_max: "2028-09-21T00:00:00Z" }]) {
    await assert.rejects(run("calendar_list_events", { ...dates, ...extra }), /RFC3339|range/);
  }
  assert.equal(calls.length, 0);
});

test("Calendar preserves time zones, all-day exclusive end dates and event pagination", async () => {
  const { run, calls } = setup(() => ({ summary: "Team", timeZone: "Europe/Prague", nextPageToken: "next", items: [
    { id: "all-day", summary: "Offsite", start: { date: "2026-09-21" }, end: { date: "2026-09-22" }, description: "<p>Team &amp; partners</p>" },
    { id: "timed", start: { dateTime: "2026-09-21T11:00:00+02:00", timeZone: "Europe/Prague" }, end: { dateTime: "2026-09-21T12:00:00+02:00", timeZone: "Europe/Prague" }, htmlLink: "https://calendar.google.com/calendar/event?eid=timed" },
  ] }));
  const { result } = await run("calendar_list_events", { ...dates, calendar_id: "team@example.test", page_token: "before" });
  assert.equal(calls[0].url.pathname, "/calendar/v3/calendars/team%40example.test/events");
  assert.equal(calls[0].url.searchParams.get("singleEvents"), "true"); assert.equal(calls[0].url.searchParams.get("timeMin"), dates.time_min);
  assert.equal(calls[0].url.searchParams.get("pageToken"), "before");
  assert.equal(result.events[0].allDay, true); assert.equal(result.events[0].end.date, "2026-09-22"); assert.equal(result.allDayEndIsExclusive, true);
  assert.equal(result.events[0].description, "Team & partners"); assert.equal(result.events[1].start.timeZone, "Europe/Prague");
  assert.equal(result.events[1].url, "https://calendar.google.com/calendar/event?eid=timed"); assert.equal(result.nextPageToken, "next");
});

test("Calendar list distinguishes available calendars from enabled calendars and accepts page tokens", async () => {
  const { run, calls } = setup(() => ({ items: [{ id: account.email, summary: "Main", primary: true }, { id: "other@example.test", summary: "Other" }], nextPageToken: "more" }));
  const { result } = await run("calendar_list_calendars", { page_token: "before" });
  assert.equal(result.calendars[0].enabled, true); assert.equal(result.calendars[1].enabled, false);
  assert.equal(calls[0].url.searchParams.get("pageToken"), "before"); assert.equal(result.nextPageToken, "more");
});

test("Calendar normalizes the primary email alias to the configured API calendar ID", async () => {
  const { run, calls } = setup(() => ({ items: [] }));
  const { result } = await run("calendar_list_events", { ...dates, calendar_id: account.email });
  assert.equal(calls[0].url.pathname, "/calendar/v3/calendars/primary/events");
  assert.equal(result.calendarId, "primary");
});

test("Google service errors redact transport details and Google response bodies", async () => {
  const { run } = setup(() => new Response('{"error":"private secret=123"}', { status: 403 }));
  await assert.rejects(run("gmail_search", { query: "x" }), error => { assert.match(error.message, /^Gmail returned HTTP 403/); assert.doesNotMatch(error.message, /private|secret=123/); return true; });
  const broken = setup(() => { throw new Error("secret=456 token payload"); });
  await assert.rejects(broken.run("drive_search", { query: "x" }), error => { assert.match(error.message, /^Google Drive request failed/); assert.doesNotMatch(error.message, /secret|payload/); return true; });
  const missing = setup(() => ({}), null); await assert.rejects(missing.run("gmail_search", { query: "x" }), /no longer connected/);
});

test("Google cancellation aborts before transport and during a stalled response body", async () => {
  const caller = new AbortController(), reason = new DOMException("Stopped by the user", "AbortError"); caller.abort(reason);
  const early = setup(() => ({})); await assert.rejects(early.run("gmail_search", { query: "x" }, caller.signal), error => error === reason); assert.equal(early.calls.length, 0);
  const midway = new AbortController(); let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const late = setup(() => { setTimeout(() => midway.abort(reason), 10); return new Response(body); });
  await assert.rejects(late.run("gmail_search", { query: "x" }, midway.signal), error => error === reason); assert.equal(cancelled, true);
});
