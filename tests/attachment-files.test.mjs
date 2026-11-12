import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { addAttachment, addMessage, closeDb, createConversation, db, listAttachments, listMessages } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { candidateName, clipboardName, discardPendingUploads, ORIGINAL_NOT_KEPT, pendingUploadsDir, readPendingUpload, safeAttachmentName, saveAttachmentFile, saveFailure, saveUploads, stashUpload, sweepPendingUploads, uploadName } from "../lib/prompt/attachmentFiles.ts";
import { setWorkspaceRoot } from "../lib/tools/workspace.ts";
import { stopScheduler } from "../lib/team/scheduledTasks.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";
import { POST as upload } from "../app/api/upload/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { GET as detail } from "../app/api/conversations/[id]/route.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const temp = () => { const item = tempWorkspace(); cleanups.push(() => item.cleanup()); return item.path; };
const picture = (background = "#3265c8") => sharp({ create: { width: 12, height: 8, channels: 3, background } }).png().toBuffer();
const answered = (body, response) => body.stream ? reply(response, { content: "Done." }) : response.end(JSON.stringify({ choices: [{ message: { content: "Title" } }] }));

/** A one-page PDF with a text layer, so the upload reads it as a document. */
function textPdf(text) {
  const stream = `BT /F1 18 Tf 20 60 Td (${text}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => { const offset = Buffer.byteLength(out); out += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

async function setup(handler = answered) {
  const base = temp(), workspace = join(base, "workspace");
  const fake = await fakeProvider(handler); cleanups.push(() => fake.close());
  useProvider(fake.url, { SPARK_AGENT_HOME: join(base, "agent"), AGENT_WORKSPACE: workspace });
  return { base, workspace, fake };
}
async function uploadFiles(files, source) {
  const form = new FormData();
  for (const { name, type, bytes } of files) form.append("files", new File([bytes], name, { type }));
  if (source) form.append("source", source);
  const response = await upload(new Request("http://localhost/api/upload", { method: "POST", body: form }));
  assert.equal(response.status, 200);
  return response.json();
}
async function send(conversationId, content, attachments) {
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content, attachments } }) }));
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return text.split("\n\n").filter(frame => frame.startsWith("data: ")).map(frame => JSON.parse(frame.slice(6)));
}
const snapshot = async id => (await detail(new Request(`http://localhost/api/conversations/${id}`), { params: Promise.resolve({ id }) })).json();
const userAttachments = conversationId => listAttachments(listMessages(conversationId).filter(row => row.role === "user").map(row => row.id));

test("attachment names are safe on Windows, pasted pictures get a readable name, and extensions stay", () => {
  const cases = [
    ["..\\..\\x.png", "image/png", "x.png"], ["../../y.png", "", "y.png"], ["C:\\Users\\me\\Desktop\\hero.png", "", "hero.png"],
    ["CON.png", "", "CON_.png"], ["nul", "", "nul_"], ["con.tar.gz", "", "con_.tar.gz"], ["COM1 .txt", "", "COM1_.txt"], ["LPT9", "image/png", "LPT9_.png"],
    ["a:b.png", "", "a_b.png"], ["q\"u<o>t|e?*.png", "", "q_u_o_t_e__.png"], ["line\nbreak.png", "", "line_break.png"], ["hero.png:stream", "image/png", "hero.png_stream"],
    ["trailing. . ", "", "trailing"], ["hero.png. ", "", "hero.png"], ["...", "image/png", "attachment.png"], [".png", "", "attachment.png"],
    ["photo", "image/jpeg", "photo.jpg"], ["Report v2.0 final", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Report v2.0 final.docx"],
    ["\u202egnp.exe", "", "_gnp.exe"], ["e\u0301te\u0301.png", "", "\u00e9t\u00e9.png"], ["Návrh stránky.pdf", "application/pdf", "Návrh stránky.pdf"],
  ];
  for (const [name, mime, expected] of cases) assert.equal(safeAttachmentName(name, mime), expected, JSON.stringify(name));
  for (const long of [`${"dlouhý název ".repeat(40)}.png`, `${"😀".repeat(120)}.png`, "x".repeat(300)]) {
    const safe = safeAttachmentName(long, "image/png");
    assert.ok(Array.from(safe).length <= 100 && safe.endsWith(".png") && !/[. ]\.png$/.test(safe), safe);
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(safe), "no half of a surrogate pair");
  }
  assert.deepEqual([1, 2, 3].map(index => candidateName("hero.png", index)), ["hero.png", "hero-2.png", "hero-3.png"]);
  assert.equal(candidateName("README", 2), "README-2"); assert.equal(candidateName("site.tar.gz", 2), "site.tar-2.gz");
  const when = new Date(2026, 8, 29, 23, 15, 42);
  assert.equal(clipboardName("image/png", when), "screenshot-2026-09-29-2315.png");
  assert.equal(uploadName("image.png", "image/png", true, when), "screenshot-2026-09-29-2315.png");
  assert.equal(uploadName("image.jpeg", "image/jpeg", true, when), "screenshot-2026-09-29-2315.jpg");
  assert.equal(uploadName("hero.png", "image/png", true, when), "hero.png", "a pasted file keeps its real name");
  assert.equal(uploadName("image.png", "image/png", false, when), "image.png", "a chosen file named image.png keeps the user's name");
  assert.equal(saveFailure(Object.assign(new Error("write failed"), { code: "ENOSPC" })), "The disk is full.");
  assert.equal(saveFailure(Object.assign(new Error("denied"), { code: "EROFS" })), "The workspace folder is read-only or not accessible.");
});

test("saving never overwrites a different file, reuses identical bytes and cannot be led outside the workspace", async () => {
  const root = temp(), outside = temp();
  const first = Buffer.from("first picture"), second = Buffer.from("second picture"), third = Buffer.from("third");
  assert.deepEqual(await saveAttachmentFile(root, "hero.png", first), { path: "attachments/hero.png", reused: false });
  assert.deepEqual(await saveAttachmentFile(root, "hero.png", first), { path: "attachments/hero.png", reused: true });
  assert.deepEqual(await saveAttachmentFile(root, "hero.png", second), { path: "attachments/hero-2.png", reused: false });
  assert.deepEqual(await saveAttachmentFile(root, "hero.png", third), { path: "attachments/hero-3.png", reused: false });
  assert.deepEqual(await saveAttachmentFile(root, "hero.png", second), { path: "attachments/hero-2.png", reused: true });
  assert.deepEqual(readFileSync(join(root, "attachments", "hero.png")), first, "the first file is untouched");
  assert.deepEqual(readdirSync(join(root, "attachments")).sort(), ["hero-2.png", "hero-3.png", "hero.png"]);
  // The same bytes under another name reuse the file: a screenshot pasted twice arrives under two clipboard names.
  assert.deepEqual(await saveAttachmentFile(root, "screenshot-2026-09-29-2315.png", first), { path: "attachments/hero.png", reused: true });
  assert.deepEqual(await saveAttachmentFile(root, "notes.txt", third), { path: "attachments/hero-3.png", reused: true }, "whatever the name and extension");
  // Two files with the same bytes: the name it would be saved under first, then name order, so the choice is stable.
  writeFileSync(join(root, "attachments", "copy.png"), first);
  assert.deepEqual(await saveAttachmentFile(root, "copy.png", first), { path: "attachments/copy.png", reused: true });
  assert.deepEqual(await saveAttachmentFile(root, "other.png", first), { path: "attachments/copy.png", reused: true });
  // A name this module would never write (here with a right-to-left override) is never told to the model, even with the same bytes.
  const disguised = `badge${String.fromCharCode(0x202e)}gnp.exe`, badge = Buffer.from("badge");
  writeFileSync(join(root, "attachments", disguised), badge);
  assert.deepEqual(await saveAttachmentFile(root, "badge.png", badge), { path: "attachments/badge.png", reused: false });
  assert.deepEqual(readdirSync(join(root, "attachments")).sort(), ["badge.png", disguised, "copy.png", "hero-2.png", "hero-3.png", "hero.png"].sort());
  // A folder and a link out of the workspace hold their names; the next free name is used and nothing leaks out.
  const logo = Buffer.from("logo picture");
  mkdirSync(join(root, "attachments", "logo.png"));
  symlinkSync(outside, join(root, "attachments", "logo-2.png"), process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(await saveAttachmentFile(root, "logo.png", logo), { path: "attachments/logo-3.png", reused: false });
  assert.deepEqual(readdirSync(outside), []);
  // attachments/ itself is a junction out of the workspace: nothing is written anywhere.
  const linked = temp(); symlinkSync(outside, join(linked, "attachments"), process.platform === "win32" ? "junction" : "dir");
  const escape = await saveAttachmentFile(linked, "x.png", first).catch(error => error);
  assert.match(escape.message, /outside/); assert.equal(saveFailure(escape), "attachments/ in the workspace leads outside it.");
  assert.deepEqual(readdirSync(outside), []);
  // A file named attachments where the folder would go stays as it is.
  const blocked = temp(); writeFileSync(join(blocked, "attachments"), "not a folder");
  assert.equal(saveFailure(await saveAttachmentFile(blocked, "x.png", first).catch(error => error)), "The workspace has a file named attachments where the folder would go.");
  assert.equal(readFileSync(join(blocked, "attachments"), "utf8"), "not a folder");
});

test("pending originals are kept byte for byte until sent, refused when changed and swept after a day", async () => {
  const base = temp(); process.env.SPARK_AGENT_HOME = join(base, "agent");
  const bytes = Buffer.from([0, 1, 2, 250, 255]);
  const changed = await stashUpload("hero.png", "image/png", bytes);
  assert.match(changed, /^[a-f0-9]{32}$/); assert.equal(pendingUploadsDir(), join(base, "agent", "tmp", "uploads"));
  assert.deepEqual((await readPendingUpload(changed)).data, bytes);
  for (const id of ["../../secret", "A".repeat(32), ""]) assert.equal(await readPendingUpload(id), null);
  writeFileSync(join(pendingUploadsDir(), `${changed}.bin`), "changed");
  assert.equal(await readPendingUpload(changed), null, "a changed original is not saved as the attachment");
  const kept = await stashUpload("new.png", "image/png", bytes), old = await stashUpload("old.png", "image/png", bytes);
  const dayAgo = (Date.now() - 25 * 3600 * 1000) / 1000;
  for (const extension of ["bin", "json"]) utimesSync(join(pendingUploadsDir(), `${old}.${extension}`), dayAgo, dayAgo);
  writeFileSync(join(pendingUploadsDir(), "unrelated.txt"), "not a pending upload");
  assert.equal(await sweepPendingUploads(), 2);
  assert.equal(await readPendingUpload(old), null); assert.ok(await readPendingUpload(kept));
  const missing = await saveUploads(temp(), [old]);
  assert.match(missing.get(old).error, /no longer on this computer/);
  await discardPendingUploads([kept, changed]);
  assert.deepEqual(readdirSync(pendingUploadsDir()), ["unrelated.txt"], "only pending uploads are removed");
});

test("a sent PNG and PDF land byte-identical in attachments/, the model is told where, and view_image opens the file", async () => {
  const wire = [];
  const { workspace, base } = await setup((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Title" } }] }));
    wire.push(body);
    if (wire.length === 1) return reply(response, { calls: [{ name: "view_image", args: { path: "attachments/hero.png" } }] });
    return reply(response, { content: "The page follows the screenshot." });
  });
  const png = await picture(), removedPng = await picture("#c83232"), pdf = textPdf("Brief for the landing page");
  const uploaded = await uploadFiles([{ name: "hero.png", type: "image/png", bytes: png }, { name: "brief.pdf", type: "application/pdf", bytes: pdf },
    { name: "removed.png", type: "image/png", bytes: removedPng }]);
  assert.deepEqual(uploaded.failures, []);
  const [image, document, removed] = uploaded.attachments;
  assert.equal(document.kind, "document"); assert.match(document.text, /Brief for the landing page/);
  assert.ok(image.upload && document.upload && removed.upload && new Set([image.upload, document.upload, removed.upload]).size === 3);
  assert.ok(!existsSync(join(workspace, "attachments")), "nothing is written before the message is sent");
  // The composer removed the third attachment before sending: it is not sent, so it is never written.
  const conversation = createConversation("New chat");
  const events = await send(conversation.id, "Build a working HTML/CSS page from this screenshot.", [image, document]);
  assert.deepEqual(readFileSync(join(workspace, "attachments", "hero.png")), png);
  assert.deepEqual(readFileSync(join(workspace, "attachments", "brief.pdf")), pdf);
  assert.deepEqual(readdirSync(join(workspace, "attachments")).sort(), ["brief.pdf", "hero.png"]);
  assert.deepEqual(readdirSync(base).sort(), ["agent", "workspace"]);

  const rows = userAttachments(conversation.id), imageRow = rows.find(row => row.kind === "image");
  assert.deepEqual(rows.map(row => [row.name, row.workspace_path, row.save_error]).sort(), [["brief.pdf", "attachments/brief.pdf", ""], ["hero.png", "attachments/hero.png", ""]]);
  const user = wire[0].messages.find(message => message.role === "user" && Array.isArray(message.content));
  assert.equal(user.content[0].text, "Build a working HTML/CSS page from this screenshot.\n\n--- attached: brief.pdf (saved as attachments/brief.pdf) ---\n[page 1]\nBrief for the landing page");
  assert.equal(user.content[1].text, `Image attachment: hero.png (attachment_id: ${imageRow.id}, saved as attachments/hero.png)`);
  assert.equal(user.content[2].type, "image_url", "the picture itself still goes to the model");
  // The model's view_image call on the saved path reads the file and sends its pixels with the next request.
  const tool = wire[1].messages.find(message => message.role === "tool");
  assert.match(tool.content, /"path":"attachments\/hero\.png"/);
  assert.ok(tool.content.includes(`"sha256":"${createHash("sha256").update(png).digest("hex")}"`), "the tool read the same bytes the user attached");
  assert.ok(!/error/i.test(tool.content), tool.content);
  const evidence = wire[1].messages.filter(message => message.role === "user" && Array.isArray(message.content)).flatMap(message => message.content);
  assert.ok(evidence.some(part => part.type === "text" && part.text.startsWith("Tool image evidence from view_image")));
  assert.equal(listMessages(conversation.id).find(row => row.name === "view_image").state, "done");

  assert.deepEqual(events[0], { type: "attachment_files", files: [{ id: image.id, path: "attachments/hero.png" }, { id: document.id, path: "attachments/brief.pdf" }] });
  assert.ok(events.some(event => event.type === "run" && event.run.status === "completed"));
  const shown = (await snapshot(conversation.id)).messages.find(message => message.role === "user").attachments;
  assert.deepEqual(shown.map(item => [item.name, item.path, item.saveError]).sort(), [["brief.pdf", "attachments/brief.pdf", undefined], ["hero.png", "attachments/hero.png", undefined]]);
  // Sent originals leave the pending folder; the removed one waits there for the sweep.
  assert.equal(await readPendingUpload(image.upload), null); assert.equal(await readPendingUpload(document.upload), null);
  assert.ok(await readPendingUpload(removed.upload));

  // The same screenshot again reuses its file; a different one with the same name gets a new name.
  const again = await uploadFiles([{ name: "hero.png", type: "image/png", bytes: png }, { name: "hero.png", type: "image/png", bytes: removedPng }]);
  const second = await send(conversation.id, "Two more.", again.attachments);
  assert.deepEqual(second[0].files.map(file => file.path), ["attachments/hero.png", "attachments/hero-2.png"]);
  assert.deepEqual(readFileSync(join(workspace, "attachments", "hero-2.png")), removedPng);
  assert.deepEqual(readFileSync(join(workspace, "attachments", "hero.png")), png);
});

test("the setting when the message is sent decides: off writes nothing and drops the original, on saves it however it was switched", async () => {
  const { workspace, fake } = await setup();
  const [png, late, toggled, dropped] = await Promise.all(["#3265c8", "#c83232", "#2f9e62", "#9e2f8a"].map(picture));
  const setting = saveAttachments => saveHarnessSettings({ ...harnessSettings(), saveAttachments });
  const chats = () => fake.requests.filter(body => body.stream);
  const conversation = createConversation("New chat");
  // Off when attached and when sent: nothing is written, the model is told no path, and the original does not stay.
  setting(false);
  const uploaded = await uploadFiles([{ name: "hero.png", type: "image/png", bytes: png }]);
  assert.ok(uploaded.attachments[0].upload, "the original waits for the message, whose sending decides");
  const events = await send(conversation.id, "Look at this.", uploaded.attachments);
  assert.ok(!existsSync(join(workspace, "attachments")));
  assert.ok(!events.some(event => event.type === "attachment_files"));
  assert.equal(await readPendingUpload(uploaded.attachments[0].upload), null);
  assert.deepEqual(readdirSync(pendingUploadsDir()), [], "nothing is kept after the message is sent");
  const user = chats()[0].messages.find(message => message.role === "user" && Array.isArray(message.content));
  assert.equal(user.content[1].text, `Image attachment: hero.png (attachment_id: ${userAttachments(conversation.id)[0].id})`);
  // Attached while off, switched on before sending: saved.
  const afterOn = await uploadFiles([{ name: "late.png", type: "image/png", bytes: late }]);
  setting(true);
  assert.deepEqual((await send(conversation.id, "Now save it.", afterOn.attachments))[0], { type: "attachment_files", files: [{ id: afterOn.attachments[0].id, path: "attachments/late.png" }] });
  assert.deepEqual(readFileSync(join(workspace, "attachments", "late.png")), late);
  // Switched off and on again between upload and send: saved.
  const twice = await uploadFiles([{ name: "toggled.png", type: "image/png", bytes: toggled }]);
  setting(false); setting(true);
  assert.deepEqual((await send(conversation.id, "Toggled.", twice.attachments))[0].files.map(file => file.path), ["attachments/toggled.png"]);
  // Attached while on, switched off before sending: not written, and the original goes.
  const beforeOff = await uploadFiles([{ name: "dropped.png", type: "image/png", bytes: dropped }]);
  setting(false);
  assert.ok(!(await send(conversation.id, "Not this one.", beforeOff.attachments)).some(event => event.type === "attachment_files"));
  assert.equal(await readPendingUpload(beforeOff.attachments[0].upload), null);
  assert.deepEqual(readdirSync(join(workspace, "attachments")).sort(), ["late.png", "toggled.png"]);
  const last = chats().at(-1).messages.findLast(message => message.role === "user" && Array.isArray(message.content));
  assert.equal(last.content[1].text, `Image attachment: dropped.png (attachment_id: ${userAttachments(conversation.id).find(row => row.name === "dropped.png").id})`, "no saved path is told");
  // An original the upload could not keep (here a file where the pending folder would go): silent while saving is off, and
  // once it is on, the chip says why the attachment was not saved while the message still goes out.
  rmSync(pendingUploadsDir(), { recursive: true }); writeFileSync(pendingUploadsDir(), "not a folder");
  const unkept = await uploadFiles([{ name: "unkept.png", type: "image/png", bytes: png }]);
  assert.deepEqual([unkept.attachments[0].upload, unkept.failures], [undefined, []], "with saving off no failure is reported");
  setting(true);
  const noted = await send(conversation.id, "Without an original.", unkept.attachments);
  assert.deepEqual(noted[0], { type: "attachment_files", files: [{ id: unkept.attachments[0].id, error: ORIGINAL_NOT_KEPT }] });
  assert.ok(noted.some(event => event.type === "run" && event.run.status === "completed"));
  assert.equal(userAttachments(conversation.id).find(row => row.name === "unkept.png").save_error, ORIGINAL_NOT_KEPT);
  const reported = await uploadFiles([{ name: "reported.png", type: "image/png", bytes: png }]);
  assert.match(reported.failures.join(" "), /^reported\.png can be sent, but not saved in the workspace: /, "with saving on the upload says so at once");
});

test("hostile and pasted names stay inside attachments/", async () => {
  const { workspace, base } = await setup();
  const long = `${"x".repeat(300)}.png`;
  const names = ["..\\..\\x.png", "../../y.png", "CON.png", "a:b.png", long];
  const files = await Promise.all(names.map(async (name, index) => ({ name, type: "image/png", bytes: await picture(`#${String(index * 2 + 1).repeat(6)}`) })));
  const uploaded = await uploadFiles(files);
  assert.deepEqual(uploaded.failures, []);
  const conversation = createConversation("New chat");
  const events = await send(conversation.id, "Hostile names.", uploaded.attachments);
  const paths = events[0].files.map(file => file.path);
  assert.deepEqual(paths, ["attachments/x.png", "attachments/y.png", "attachments/CON_.png", "attachments/a_b.png", `attachments/${"x".repeat(96)}.png`]);
  for (const [index, path] of paths.entries()) assert.deepEqual(readFileSync(join(workspace, ...path.split("/"))), files[index].bytes);
  assert.deepEqual(readdirSync(workspace), ["attachments"]);
  assert.deepEqual(readdirSync(base).sort(), ["agent", "workspace"]);
  assert.ok(!existsSync(join(dirname(base), "x.png")) && !existsSync(join(dirname(base), "y.png")));
  // A pasted screenshot arrives as image.png and is saved under a readable name.
  const shot = await picture("#123456");
  const pasted = await uploadFiles([{ name: "image.png", type: "image/png", bytes: shot }], "clipboard");
  assert.match(pasted.attachments[0].name, /^screenshot-\d{4}-\d{2}-\d{2}-\d{4}\.png$/);
  const saved = await send(conversation.id, "Pasted.", pasted.attachments);
  assert.deepEqual(saved[0].files[0].path, `attachments/${pasted.attachments[0].name}`);
  assert.deepEqual(readFileSync(join(workspace, "attachments", pasted.attachments[0].name)), shot);
  // Pasted again with the bytes of a file already saved under another name: that file, not a copy.
  const repeated = await uploadFiles([{ name: "image.png", type: "image/png", bytes: files[0].bytes }], "clipboard");
  assert.deepEqual((await send(conversation.id, "Pasted again.", repeated.attachments))[0].files.map(file => file.path), ["attachments/x.png"]);
  // An id the upload route did not issue reads nothing and writes nothing.
  const before = readdirSync(join(workspace, "attachments")).sort();
  const forged = await send(conversation.id, "Forged.", [{ ...pasted.attachments[0], id: "forged", upload: "../../../secret" }, { ...pasted.attachments[0], id: "unknown", upload: "0".repeat(32) }]);
  assert.deepEqual(forged[0].files, [{ id: "forged", error: ORIGINAL_NOT_KEPT }, { id: "unknown", error: "The original file is no longer on this computer. Attach it again to save it in the workspace." }]);
  assert.deepEqual(readdirSync(join(workspace, "attachments")).sort(), before);
});

test("a scanned PDF is saved once, and each page the model sees names that file", async () => {
  const { workspace, fake } = await setup();
  const stream = "0.2 0.4 0.8 rg 10 10 80 80 re f";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>", `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>"];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => { const offset = Buffer.byteLength(text); text += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset; });
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const scan = Buffer.from(text, "latin1");
  const uploaded = await uploadFiles([{ name: "scan.pdf", type: "application/pdf", bytes: scan }]);
  assert.deepEqual(uploaded.attachments.map(item => [item.name, item.kind]), [["scan.pdf (page 1)", "image"], ["scan.pdf (page 2)", "image"]]);
  assert.equal(new Set(uploaded.attachments.map(item => item.upload)).size, 1, "the pages share one original");
  const conversation = createConversation("New chat");
  const events = await send(conversation.id, "Read the scan.", uploaded.attachments);
  assert.deepEqual(events[0].files.map(file => file.path), ["attachments/scan.pdf", "attachments/scan.pdf"]);
  assert.deepEqual(readdirSync(join(workspace, "attachments")), ["scan.pdf"]);
  assert.deepEqual(readFileSync(join(workspace, "attachments", "scan.pdf")), scan);
  const rows = userAttachments(conversation.id);
  const lines = fake.requests.find(body => body.stream).messages.find(message => message.role === "user" && Array.isArray(message.content)).content.filter(part => part.type === "text").slice(1).map(part => part.text);
  assert.deepEqual(lines, rows.map(row => `Image attachment: ${row.name} (attachment_id: ${row.id}, saved as attachments/scan.pdf)`));
});

test("a failed save leaves a short note and the message still goes out with its attachment", async () => {
  const { workspace, fake } = await setup();
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "attachments"), "a file where the folder would go");
  const png = await picture();
  const uploaded = await uploadFiles([{ name: "hero.png", type: "image/png", bytes: png }]);
  const conversation = createConversation("New chat");
  const events = await send(conversation.id, "Use this.", uploaded.attachments);
  assert.deepEqual(events[0], { type: "attachment_files", files: [{ id: uploaded.attachments[0].id, error: "The workspace has a file named attachments where the folder would go." }] });
  assert.ok(events.some(event => event.type === "run" && event.run.status === "completed"));
  const [row] = userAttachments(conversation.id);
  assert.equal(row.workspace_path, ""); assert.match(row.save_error, /file named attachments/);
  const user = fake.requests.find(body => body.stream).messages.find(message => message.role === "user" && Array.isArray(message.content));
  assert.equal(user.content[1].text, `Image attachment: hero.png (attachment_id: ${row.id})`, "no path is claimed");
  assert.equal(user.content[2].type, "image_url", "the attachment still goes to the model");
  assert.equal((await snapshot(conversation.id)).messages[0].attachments[0].saveError, row.save_error);
  assert.equal(readFileSync(join(workspace, "attachments"), "utf8"), "a file where the folder would go");
});

test("older attachments without a path render exactly as before; an older database gains the columns", async () => {
  const base = temp();
  // A database from before this change: the original attachments table, one stored row.
  const path = join(base, "old.db"), old = new DatabaseSync(path);
  old.exec(`CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', endpoint TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, role TEXT NOT NULL, content TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE attachments (id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, name TEXT NOT NULL, mime TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '');
    INSERT INTO conversations VALUES ('c1', 'Old chat', '', '', 1, 1);
    INSERT INTO messages VALUES ('m1', 'c1', 'user', 'Look at these.', 1);
    INSERT INTO attachments VALUES ('a1', 'm1', 'old.png', 'image/png', 'image', '', 'data:image/png;base64,YQ==');
    INSERT INTO attachments VALUES ('a2', 'm1', 'notes.txt', 'text/plain', 'document', 'Old notes', '');`);
  old.close();
  useProvider("http://127.0.0.1:9/v1", { SPARK_CHAT_DB: path, SPARK_AGENT_HOME: join(base, "agent") });
  db(); closeDb();
  const rows = listAttachments(["m1"]);
  assert.deepEqual(rows.map(row => [row.id, row.name, row.data || row.text, row.workspace_path, row.save_error]).sort(),
    [["a1", "old.png", "data:image/png;base64,YQ==", "", ""], ["a2", "notes.txt", "Old notes", "", ""]], "rows are kept and the columns added once");
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", contextTokens: 32768, maxTokens: 1024 };
  const render = async conversationId => (await prepareMessages(conversationId, 1, cfg, base)).messages.find(message => message.role === "user" && Array.isArray(message.content)).content;
  assert.deepEqual(await render("c1"), [
    { type: "text", text: "Look at these.\n\n--- attached: notes.txt ---\nOld notes" },
    { type: "text", text: "Image attachment: old.png (attachment_id: a1)" },
    { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } },
  ]);
  // The same message with saved originals: one short addition on the lines the model already reads.
  const conversation = createConversation("New chat"), message = addMessage(conversation.id, "user", "Look at these.");
  addAttachment(message.id, { name: "notes.txt", mime: "text/plain", kind: "document", text: "Old notes", data: "", workspace_path: "attachments/notes.txt" });
  addAttachment(message.id, { name: "old.png", mime: "image/png", kind: "image", text: "", data: "data:image/png;base64,YQ==", workspace_path: "attachments/old.png" });
  const image = listAttachments([message.id]).find(row => row.kind === "image");
  assert.deepEqual(await render(conversation.id), [
    { type: "text", text: "Look at these.\n\n--- attached: notes.txt (saved as attachments/notes.txt) ---\nOld notes" },
    { type: "text", text: `Image attachment: old.png (attachment_id: ${image.id}, saved as attachments/old.png)` },
    { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } },
  ]);
});

test("the chat view puts the saved path, or the reason it was not saved, on the sent turn's chips", () => {
  const chip = (id, name) => ({ id, name, mime: "image/png", kind: "image", text: "", data: "", note: "12 KB", upload: "f".repeat(32) });
  const chips = [chip("a1", "hero.png"), chip("a2", "logo.png"), chip("a3", "kept.png")];
  let state = chatViewReducer(EMPTY_CHAT_VIEW, { type: "turnAdded", id: "turn-1", question: "Q", attachments: chips });
  const stream = event => chatViewReducer(state, { type: "streamEvent", turnId: "turn-1", conversationId: "c1", fallbackBotId: "spark", event });
  state = stream({ type: "attachment_files", files: [{ id: "a1", path: "attachments/hero.png" }, { id: "a2", error: "The disk is full." }] });
  const [hero, logo, kept] = state.turns[0].attachments;
  assert.equal(hero.path, "attachments/hero.png"); assert.equal(hero.saveError, undefined); assert.equal(hero.note, "12 KB");
  assert.equal(logo.path, undefined); assert.equal(logo.saveError, "The disk is full.");
  assert.equal(kept, chips[2], "an unmatched chip is untouched");
  assert.equal(stream({ type: "attachment_files" }), state, "a frame without its payload is dropped");
  assert.equal(stream({ type: "attachment_files", files: [{ id: "other", path: "attachments/other.png" }] }), state, "no matching chip, no new state");
});

test("unsent originals go after a day when the app starts, without waiting for another upload", async () => {
  const base = temp();
  useProvider("http://127.0.0.1:9/v1", { SPARK_AGENT_HOME: join(base, "agent"), NEXT_RUNTIME: "nodejs" });
  delete process.env.NEXT_PHASE;
  const bytes = Buffer.from("a draft's picture");
  const recent = await stashUpload("recent.png", "image/png", bytes), old = await stashUpload("old.png", "image/png", bytes);
  const dayAgo = (Date.now() - 25 * 3600 * 1000) / 1000;
  for (const extension of ["bin", "json"]) utimesSync(join(pendingUploadsDir(), `${old}.${extension}`), dayAgo, dayAgo);
  cleanups.push(() => { stopScheduler(); clearInterval(globalThis.sparkUploadSweep); delete globalThis.sparkUploadSweep; delete globalThis.sparkTaskStopped; });
  const { register } = await import("../instrumentation.ts");
  await register();
  for (let i = 0; i < 300 && await readPendingUpload(old); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await readPendingUpload(old), null, "the start of the app removed the day-old original");
  assert.ok(await readPendingUpload(recent), "a newer one still waits for its message");
  assert.ok(globalThis.sparkUploadSweep, "and the sweep comes back every hour while the app runs");
});

test("the file-name filter is written with escapes, so its source shows every character it removes", () => {
  const source = readFileSync(new URL("../lib/prompt/attachmentFiles.ts", import.meta.url), "utf8");
  // Only visible characters outside ASCII: the ellipsis in a comment. The direction and zero-width marks are escapes.
  assert.deepEqual([...new Set(source.match(/[^\x00-\x7f]/g))], ["…"]);
  for (const range of ["200b-", "200f", "202a-", "202e", "2066-", "2069", "feff", "00b9", "00b2", "00b3"]) assert.ok(source.includes(String.fromCharCode(92) + "u" + range), range);
  // The filter still removes each of them.
  for (const code of [0x200b, 0x200d, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0xfeff]) assert.equal(safeAttachmentName(`x${String.fromCharCode(code)}y.png`), "x_y.png", code.toString(16));
  for (const code of [0xb9, 0xb2, 0xb3]) assert.equal(safeAttachmentName(`COM${String.fromCharCode(code)}.txt`), `COM${String.fromCharCode(code)}_.txt`, code.toString(16));
});

test("the same picture pasted twice reuses its file, and an older message keeps pointing at the workspace it was saved in", async () => {
  const { workspace, base, fake } = await setup();
  const png = await picture(), notes = Buffer.from("Meeting notes\n");
  const chats = () => fake.requests.filter(body => body.stream);
  const conversation = createConversation("New chat");
  const first = await uploadFiles([{ name: "image.png", type: "image/png", bytes: png }, { name: "notes.txt", type: "text/plain", bytes: notes }], "clipboard");
  const pasted = first.attachments[0].name;
  await send(conversation.id, "Here they are.", first.attachments);
  // Pasted again later: another clipboard name, the same bytes, the same file.
  const again = await uploadFiles([{ name: "screenshot-2030-01-01-0000.png", type: "image/png", bytes: png }]);
  assert.deepEqual((await send(conversation.id, "Same one again.", again.attachments))[0].files.map(file => file.path), [`attachments/${pasted}`]);
  assert.deepEqual(readdirSync(join(workspace, "attachments")).sort(), ["notes.txt", pasted].sort());
  const rows = userAttachments(conversation.id), image = rows.find(row => row.name === pasted), text = rows.find(row => row.name === "notes.txt");
  const told = () => {
    const firstUser = chats().at(-1).messages.find(message => message.role === "user" && Array.isArray(message.content) && message.content[0].text.startsWith("Here they are."));
    return [firstUser.content[0].text.split("\n")[2], firstUser.content[1].text];
  };
  assert.deepEqual(told(), [`--- attached: notes.txt (saved as attachments/notes.txt) ---`, `Image attachment: ${pasted} (attachment_id: ${image.id}, saved as attachments/${pasted})`]);
  // The default workspace changes: the next run works elsewhere, and the older message names its files where they are.
  const other = join(base, "second-workspace");
  setWorkspaceRoot(other);
  await send(conversation.id, "Continue in the new folder.", []);
  assert.deepEqual(told(), [`--- attached: notes.txt (saved as ${join(workspace, "attachments", "notes.txt")}) ---`, `Image attachment: ${pasted} (attachment_id: ${image.id}, saved as ${join(workspace, "attachments", pasted)})`]);
  assert.ok(!existsSync(join(other, "attachments")), "nothing was copied into the new workspace");
  // The chips name the workspace each file was saved in; back in the first workspace the request reads exactly as before.
  const shown = (await snapshot(conversation.id)).messages.filter(message => message.role === "user" && message.attachments).flatMap(message => message.attachments);
  assert.deepEqual([...new Set(shown.map(item => item.savedIn))], [workspace]);
  setWorkspaceRoot(workspace);
  await send(conversation.id, "Back home.", []);
  assert.deepEqual(told(), [`--- attached: notes.txt (saved as attachments/notes.txt) ---`, `Image attachment: ${pasted} (attachment_id: ${image.id}, saved as attachments/${pasted})`]);
  assert.equal(text.workspace_path, "attachments/notes.txt");
});
