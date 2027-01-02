import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { createGoogleToolRunner, googleToolDefinitions, googleToolService } from "../lib/integrations/googleWorkspaceTools.ts";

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
  return { calls, run: (name, args = {}, signal, caller) => run(name, { account_id: "account-1", ...args }, signal, caller) };
}
/** A one-page PDF with a text layer (the same shape tests/attachment-files.test.mjs uploads). */
function textPdf(value) {
  const stream = `BT /F1 18 Tf 20 60 Td (${value}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => { const offset = Buffer.byteLength(out); out += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
/** A minimal DOCX: an uncompressed ZIP with the three parts a reader needs. */
function docx(value) {
  const files = {
    "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:body></w:document>`,
  };
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), path = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(path.length, 26);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(path.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, path, data); centrals.push(central, path); offset += 30 + path.length + data.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

test("Gmail discovery can flag a newsletter without exposing the unsubscribe URL", async () => {
  const { calls, run } = setup((_url, n) => n === 1 ? { messages: [{ id: "m" }] }
    : { id: "m", labelIds: ["INBOX"], payload: { headers: [{ name: "List-Unsubscribe", value: "<mailto:private@example.test>" }] } });
  const { result } = await run("gmail_search", { query: "newer_than:7d" }, undefined, { newsletterFlag: true });
  assert.equal(result.messages[0].newsletter, true);
  assert.ok(calls[1].url.searchParams.getAll("metadataHeaders").includes("List-Unsubscribe"));
  assert.ok(!JSON.stringify(result).includes("private@example.test"));
});

test("Drive folder listings use an exact parent filter with validated IDs", async () => {
  const { calls, run } = setup(() => ({ files: [{ id: "abc", name: "item", starred: true }] }));
  await assert.rejects(run("drive_search", { folder_id: "bad' or shared=true" }), /valid Google/);
  await assert.rejects(run("drive_search", {}), /query/);
  const { result } = await run("drive_search", { folder_id: "folder_123" });
  assert.equal(result.files[0].starred, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.get("q"), "trashed = false and 'folder_123' in parents");
});

test("Google tool catalog is read-only and rejects unknown tools and arguments before transport", async () => {
  assert.deepEqual(googleToolDefinitions.map(tool => tool.function.name), ["gmail_search", "gmail_read_messages", "gmail_read_thread", "gmail_read_attachment", "drive_search", "drive_read_document", "calendar_list_calendars", "calendar_list_events"]);
  assert.equal(googleToolService("gmail_read_attachment"), "gmail");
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
    { partId: "1", filename: "private.pdf", mimeType: "application/pdf", body: { attachmentId: "attachment-one", size: 2048 } },
  ] } };
  const { run, calls } = setup(() => ({ messages: [message, { id: "m2", threadId: "t1", payload: plain("a".repeat(20_000)) }] }));
  const { result } = await run("gmail_read_thread", { thread_id: "t1" });
  assert.equal(calls.length, 1); assert.equal(calls[0].url.searchParams.get("format"), "full");
  // Listed with the partId gmail_read_attachment takes, never fetched by a thread read.
  assert.equal(result.messages[0].text, "Plain body čau"); assert.deepEqual(result.messages[0].attachments, [{ partId: "1", filename: "private.pdf", mimeType: "application/pdf", size: 2048 }]);
  assert.equal(result.messages[1].text.length, 12_000); assert.equal(result.truncated, true);
  assert.match(result.attachmentNote, /not fetched/);
});

test("Gmail names the attachment reader only to a bot whose toolset has it", async () => {
  const message = { id: "m1", threadId: "t1", payload: { mimeType: "multipart/mixed", parts: [plain("See attached"),
    { partId: "1", filename: "report.pdf", mimeType: "application/pdf", body: { attachmentId: "attachment-one", size: 2048 } }] } };
  for (const [name, args] of [["gmail_read_messages", { message_ids: ["m1"] }], ["gmail_read_thread", { thread_id: "t1" }]]) {
    const { run } = setup(() => name === "gmail_read_thread" ? { messages: [message] } : message);
    assert.match((await run(name, args)).result.attachmentNote, /read one with gmail_read_attachment/);
    assert.match((await run(name, args, undefined, { offers: tool => tool === "gmail_read_attachment" })).result.attachmentNote, /read one with gmail_read_attachment/);
    const { result } = await run(name, args, undefined, { offers: tool => tool !== "gmail_read_attachment" });
    assert.doesNotMatch(result.attachmentNote, /gmail_read_attachment/); assert.match(result.attachmentNote, /cannot read them: if one matters, say it was not read/);
    assert.equal(result.messages[0].attachments[0].filename, "report.pdf", "the listing itself stays");
  }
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

test("Drive refuses unsupported formats, disabled exports and oversized files without fetching bytes", async () => {
  for (const mimeType of ["application/zip", "application/vnd.google-apps.drawing", "application/vnd.google-apps.shortcut", "image/png"]) {
    const { run, calls } = setup(() => ({ name: "Private", mimeType }));
    await assert.rejects(run("drive_read_document", { file_id: "doc-1" }), /not supported\. Native Google Docs, Sheets and Slides/); assert.equal(calls.length, 1);
  }
  for (const mimeType of ["application/vnd.google-apps.document", "application/pdf"]) {
    const { run, calls } = setup(() => ({ mimeType, capabilities: { canDownload: false } }));
    await assert.rejects(run("drive_read_document", { file_id: "doc-1" }), /disabled/); assert.equal(calls.length, 1);
  }
  const { run, calls } = setup(() => ({ name: "Scan archive.pdf", mimeType: "application/pdf", size: String(10 * 1024 * 1024 + 1) }));
  await assert.rejects(run("drive_read_document", { file_id: "doc-1" }), /Scan archive\.pdf is 10\.0 MB; PDF and DOCX files up to 10\.0 MB/); assert.equal(calls.length, 1);
});

test("Drive reads uploaded PDF and DOCX through the document reader, whole and bounded", async () => {
  for (const [mimeType, bytes, expected] of [["application/pdf", textPdf("Quarterly plan for Prague"), "[page 1]\nQuarterly plan for Prague"], [DOCX, docx("Board minutes čau"), "Board minutes čau"]]) {
    const { run, calls } = setup((_url, call) => call === 1 ? { id: "doc-1", name: "Report", mimeType, size: String(bytes.length) } : new Response(bytes, { headers: { "content-type": mimeType } }));
    const outcome = await run("drive_read_document", { file_id: "doc-1" });
    assert.equal(outcome.result.text, expected); assert.equal(outcome.result.truncated, false); assert.equal(outcome.images, undefined);
    assert.equal(calls.length, 2); assert.equal(calls[1].url.pathname, "/drive/v3/files/doc-1"); assert.equal(calls[1].url.searchParams.get("alt"), "media");
    assert.equal(outcome.result.url, "https://drive.google.com/file/d/doc-1/view");
  }
  // A damaged file says so instead of passing parser internals on.
  const broken = setup((_url, call) => call === 1 ? { name: "Broken.pdf", mimeType: "application/pdf" } : new Response("not a pdf", { headers: { "content-type": "application/pdf" } }));
  await assert.rejects(broken.run("drive_read_document", { file_id: "doc-1" }), /Broken\.pdf could not be read as PDF; it may be damaged or password-protected/);
  // A file larger than its metadata said is cut off by the stream, not parsed half-read.
  const lying = setup((_url, call) => call === 1 ? { name: "Big.pdf", mimeType: "application/pdf", size: "100" } : new Response(new Uint8Array(10 * 1024 * 1024 + 1), { headers: { "content-type": "application/pdf" } }));
  await assert.rejects(lying.run("drive_read_document", { file_id: "doc-1" }), /safe size limit/);
});

test("Drive exports Sheets as CSV of the first sheet and Slides as text, with their own source links", async () => {
  for (const [mimeType, exported, link] of [["application/vnd.google-apps.spreadsheet", "text/csv", "spreadsheets"], ["application/vnd.google-apps.presentation", "text/plain", "presentation"]]) {
    const { run, calls } = setup((_url, call) => call === 1 ? { id: "doc-1", name: "Deck", mimeType } : new Response("Region,Sales\nPrague,12", { headers: { "content-type": `${exported}; charset=utf-8` } }));
    const { result } = await run("drive_read_document", { file_id: "doc-1" });
    assert.equal(calls[1].url.pathname, "/drive/v3/files/doc-1/export"); assert.equal(calls[1].url.searchParams.get("mimeType"), exported);
    assert.equal(result.text, "Region,Sales\nPrague,12"); assert.equal(result.url, `https://docs.google.com/${link}/d/doc-1/edit`);
    if (exported === "text/csv") assert.match(result.coverage, /only the first sheet/); else assert.equal(result.coverage, undefined);
  }
  const wrong = setup((_url, call) => call === 1 ? { mimeType: "application/vnd.google-apps.spreadsheet" } : new Response("<html>", { headers: { "content-type": "text/html" } }));
  await assert.rejects(wrong.run("drive_read_document", { file_id: "doc-1" }), /unexpected document format/);
});

test("Gmail reads a listed attachment by partId through attachments.get, and refuses others before downloading", async () => {
  const attachmentId = `ANGjdJ_${"x".repeat(400)}`, pdf = textPdf("Invoice 2026-104");
  const message = { id: "m1", threadId: "t1", payload: { mimeType: "multipart/mixed", partId: "", parts: [
    { partId: "0", mimeType: "text/plain", body: { data: encode("See attached") } },
    { partId: "1", filename: "invoice.pdf", mimeType: "application/octet-stream", body: { attachmentId, size: pdf.length } },
    { partId: "2", filename: "notes.csv", mimeType: "text/csv", body: { data: encode("a,b\n1,2"), size: 7 } },
    { partId: "3", filename: "archive.zip", mimeType: "application/zip", body: { attachmentId: "zip-1", size: 100 } },
    { partId: "4", filename: "huge.pdf", mimeType: "application/pdf", body: { attachmentId: "huge-1", size: 10 * 1024 * 1024 + 1 } },
  ] } };
  const { run, calls } = setup(url => url.pathname.includes("/attachments/") ? { attachmentId, size: pdf.length, data: pdf.toString("base64url") } : message);
  const { result, images } = await run("gmail_read_attachment", { message_id: "m1", part_id: "1" });
  assert.equal(result.text, "[page 1]\nInvoice 2026-104"); assert.equal(result.filename, "invoice.pdf"); assert.equal(result.mimeType, "application/pdf");
  assert.equal(result.threadId, "t1"); assert.match(result.url, /#all\/t1$/); assert.equal(images, undefined);
  assert.deepEqual(calls.map(call => call.url.pathname), ["/gmail/v1/users/me/messages/m1", `/gmail/v1/users/me/messages/m1/attachments/${attachmentId}`]);
  assert.equal(calls[0].url.searchParams.get("format"), "full");
  // Data Gmail returned inline needs no second request.
  const inline = await run("gmail_read_attachment", { message_id: "m1", part_id: "2" });
  assert.equal(inline.result.text, "a,b\n1,2"); assert.equal(calls.length, 3);
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "3" }), /archive\.zip \(application\/zip\) is not a format this reads/);
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "4" }), /huge\.pdf is 10\.0 MB/);
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "0" }), /no attachment with that partId/);
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "9" }), /no attachment with that partId/);
  assert.equal(calls.length, 7, "each refusal read only the message, never the attachment");
  for (const part_id of ["../1", "1/attachments", "a"]) await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id }), /part_id must be/);
  await assert.rejects(run("gmail_read_attachment", { message_id: "../m1", part_id: "1" }), /resource ID/);
  assert.equal(calls.length, 7);
});

test("Gmail image attachments come back as checked, resized pictures; a malformed attachment ID is never requested", async () => {
  // Wider than the model view: what reaches the model is decoded and scaled down, never the bytes as they came.
  const png = await sharp({ create: { width: 3000, height: 600, channels: 3, background: "#2a6" } }).png().toBuffer();
  const truncated = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
  const message = { id: "m1", threadId: "t1", payload: { partId: "", mimeType: "multipart/mixed", parts: [
    { partId: "1", filename: "photo.png", mimeType: "image/png", body: { attachmentId: "img-1", size: png.length } },
    { partId: "2", filename: "drawing.svg", mimeType: "image/svg+xml", body: { attachmentId: "svg-1", size: 10 } },
    { partId: "3", filename: "odd.pdf", mimeType: "application/pdf", body: { attachmentId: "bad/../id", size: 10 } },
    { partId: "4", filename: "broken.png", mimeType: "image/png", body: { attachmentId: "img-2", size: truncated.length } },
  ] } };
  const { run, calls } = setup(url => url.pathname.endsWith("/img-2") ? { data: truncated.toString("base64url") } : url.pathname.includes("/attachments/") ? { data: png.toString("base64url") } : message);
  const { result, images } = await run("gmail_read_attachment", { message_id: "m1", part_id: "1" });
  assert.equal(images.length, 1); assert.equal(images[0].kind, "image"); assert.equal(images[0].mime, "image/webp");
  const viewed = await sharp(Buffer.from(images[0].data.split(",")[1], "base64")).metadata();
  assert.equal(viewed.format, "webp"); assert.equal(viewed.width, 1536); assert.equal(viewed.height, 307);
  assert.match(images[0].note, /3000 × 600; model view 1536 × 307/);
  assert.deepEqual(result.pictures, ["photo.png"]); assert.equal(result.text, "");
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "2" }), /not a format this reads/);
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "3" }), /invalid response/);
  // Bytes that only claim to be a picture are refused, not handed on.
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "4" }), /Gmail: broken\.png could not be read as an image/);
  assert.equal(calls.filter(call => call.url.pathname.includes("/attachments/")).length, 2);
});

test("Pictures reach only a model that takes images: an image is refused before download, a scan says why it cannot be read", async () => {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#000" } }).png().toBuffer(), scan = textPdf("");
  const message = { id: "m1", threadId: "t1", payload: { partId: "", mimeType: "multipart/mixed", parts: [
    { partId: "1", filename: "photo.png", mimeType: "image/png", body: { attachmentId: "img-1", size: png.length } },
    { partId: "2", filename: "scan.pdf", mimeType: "application/pdf", body: { attachmentId: "pdf-1", size: scan.length } },
    { partId: "3", filename: "notes.txt", mimeType: "text/plain", body: { data: encode("Plain notes"), size: 11 } },
  ] } };
  let asked = 0;
  const textOnly = { acceptsImages: async () => { asked++; return false; } }, vision = { acceptsImages: async () => true };
  const { run, calls } = setup(url => url.pathname.endsWith("/img-1") ? { data: png.toString("base64url") } : url.pathname.endsWith("/pdf-1") ? { data: scan.toString("base64url") } : message);
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "1" }, undefined, textOnly), /Gmail: photo\.png is an image, and this model does not take images\. Choose an image-capable model/);
  assert.equal(calls.filter(call => call.url.pathname.includes("/attachments/")).length, 0, "nothing was downloaded");
  await assert.rejects(run("gmail_read_attachment", { message_id: "m1", part_id: "2" }, undefined, textOnly), /Gmail: scan\.pdf has no text layer, so it can only be read as pictures of its pages, and this model does not take images/);
  // Text needs no image input, and nobody asks.
  asked = 0;
  assert.equal((await run("gmail_read_attachment", { message_id: "m1", part_id: "3" }, undefined, textOnly)).result.text, "Plain notes"); assert.equal(asked, 0);
  const scanned = await run("gmail_read_attachment", { message_id: "m1", part_id: "2" }, undefined, vision);
  assert.deepEqual(scanned.result.pictures, ["scan.pdf (page 1)"]); assert.equal(scanned.images[0].mime, "image/webp"); assert.match(scanned.images[0].note, /^scanned, 1 page; /);

  const drive = setup(url => url.searchParams.get("alt") === "media" ? new Response(scan, { headers: { "content-type": "application/pdf" } }) : { id: "doc-1", name: "Scan", mimeType: "application/pdf", size: String(scan.length) });
  await assert.rejects(drive.run("drive_read_document", { file_id: "doc-1" }, undefined, textOnly), /Google Drive: Scan has no text layer.*does not take images/);
  assert.equal((await drive.run("drive_read_document", { file_id: "doc-1" }, undefined, vision)).images[0].mime, "image/webp");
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
  await assert.rejects(run("calendar_list_events", { ...dates, calendar_id: "other@example.test" }),
    /this calendar is not enabled for agents\. Only the calendars enabled for this account are read\.$/);
  // An account as Settings connects it has its primary calendar and no other, and Settings has no control that enables
  // one: the refusal says so and no longer sends the user to "Settings > Google Workspace" for a choice that is not there.
  const primaryOnly = setup(() => { throw new Error("Unexpected request"); }, { ...account, calendarIds: ["primary"] });
  await assert.rejects(primaryOnly.run("calendar_list_events", { ...dates, calendar_id: "team@example.test" }),
    /this calendar is not enabled for agents\. Only the primary calendar is read\.$/);
  assert.equal(primaryOnly.calls.length, 0);
  // A list that holds nothing reads nothing, the primary calendar included: the refusal does not claim that one is read.
  const none = setup(() => { throw new Error("Unexpected request"); }, { ...account, calendarIds: [] });
  await assert.rejects(none.run("calendar_list_events", dates), /this calendar is not enabled for agents\. Only the calendars enabled for this account are read\.$/);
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
