import test from "node:test";
import assert from "node:assert/strict";
import { telegramAnswerParts, telegramDelivery } from "../lib/integrations/telegramFormat.ts";

const token = "123456789:" + "mock".repeat(9);
const format = text => telegramAnswerParts(text, token);
const spans = part => (part.entities ?? []).map(({ offset, length, type }) => [type, part.text.slice(offset, offset + length)]);

test("Telegram renders accents, emoji, inline filenames, code and links at their UTF-16 positions", () => {
  const file = "docs/reports/ROADMAP-2026-10-30.md";
  const code = "https://api.telegram.org/bot<TOKEN>/getMe";
  const [part] = format([
    "🙂 **Dvořák** & *Café* — `" + file + "`", "", "```", code, "```", "",
    "[**Help**](https://example.org/help) with `@username`.", "", "---", "", "1. São Paulo", "2. Zürich",
  ].join("\n"));
  assert.deepEqual(spans(part), [
    ["bold", "Dvořák"], ["italic", "Café"], ["code", file], ["pre", code], ["text_link", "Help"], ["code", "@username"],
  ]);
  assert.equal(part.entities.find(e => e.type === "text_link").url, "https://example.org/help");
  assert.ok(part.text.endsWith("1. São Paulo\n2. Zürich"));
  assert.doesNotMatch(part.text, /[`*\\]/);
});

test("rich markup is generated from safe nodes and never activates raw HTML, buttons, media or hidden credentials", () => {
  const text = [
    "# Example", "", "> **Bold** and *italic*", "", "```python", "print('<test>')", "```", "",
    '<tg-button type="callback_data" data="x">Click</tg-button>', "", "![Image](tg://photo?id=1)",
    "[Unsafe](javascript:alert)", "[Link](https://example.org/a?x=1&y=2)", "[Secret](https://example.org/" + token + ")",
  ].join("\n");
  const { html } = telegramDelivery(text, token);
  assert.match(html, /<blockquote>.*<b>Bold<\/b> and <i>italic<\/i>/);
  assert.ok(html.includes('<pre><code class="language-python">'));
  assert.ok(html.includes("&lt;test&gt;"));
  assert.ok(html.includes('href="https://example.org/a?x=1&amp;y=2"'));
  assert.ok(!html.includes(token));
  assert.doesNotMatch(html, /<tg-button|<img|tg:\/\/|javascript:|href="[^"]*redacted/);
  assert.equal(telegramDelivery("**" + token.replace(":", "&#58;") + "**", token).html, undefined);
  assert.equal(telegramDelivery("Hello!", token).html, undefined);
});

test("multipart formatting clips an entity at each boundary without breaking a surrogate pair", () => {
  const body = "a".repeat(3799) + "🙂" + "é".repeat(4000);
  const parts = format("**" + body + "**");
  assert.equal(parts.length, 3);
  assert.equal(parts.map(p => p.text).join(""), body);
  for (const part of parts) {
    assert.ok(part.text.isWellFormed() && part.text.length <= 3800);
    assert.deepEqual(spans(part), [["bold", part.text]]);
  }
});

test("Markdown cannot put masked secrets back into the text or hidden destinations", () => {
  const parts = format("[Key](https://example.org/" + token + ") [Local](file:///tmp/x) [Bad](javascript:alert)\n\n"
    + token.replace(":", "&#58;") + " and `" + token + "`");
  assert.ok(!JSON.stringify(parts).includes(token));
  assert.match(parts[0].text, /Key Local Bad/);
  assert.match(parts[0].text, /\[redacted\]/);
  assert.ok(!parts.some(p => p.entities?.some(e => e.url)));
});

test("literal punctuation, backslashes and Markdown examples inside code remain intact", () => {
  const code = "C:\\work\\doc.md **raw** & <text>";
  const [part] = format("## Report\n\n- `" + code + "`\n- A &amp; B\n\n1 < 2");
  assert.equal(part.text, "Report\n\n• " + code + "\n• A & B\n\n1 < 2");
  assert.deepEqual(spans(part), [["bold", "Report"], ["code", code]]);
});
