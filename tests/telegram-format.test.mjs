import test from "node:test";
import assert from "node:assert/strict";
import { telegramAnswerParts, telegramDelivery } from "../lib/integrations/telegramFormat.ts";

const token = "123456789:" + "mock".repeat(9);
const format = text => telegramAnswerParts(text, token);
const spans = part => (part.entities ?? []).map(({ offset, length, type }) => [type, part.text.slice(offset, offset + length)]);

test("a Czech digest uses expanded sections, inline links and separate citations in one message", () => {
  const content = [
    "Ano — **Pošta funguje**. Přišlo **38 zpráv**. Nejdůležitější jsou tyto:", "",
    "- **Nové přihlášení.** Podrobnosti jsou v nastavení účtu pod [Zabezpečení](https://example.org/account). [Zpráva v Gmailu](https://example.org/mail)",
    "- **Projekt `repo`: tři běhy `Verify` selhaly** na dvou platformách. Týká se to hlavní větve i poslední opravy.",
    "- **Faktura:** Platba za připojení je splatná **15. 1. 2027**. [Doklad][invoice]", "",
    "Další zprávy:", "",
    "- **Přístup** — Ve správě účtu si můžeš prohlédnout všechny přihlášené počítače a telefony.",
    "- **Předplatné končí**, pokud nestihneš platbu. Otevři nastavení a vyber si tarif.", "",
    "[invoice]: https://example.org/invoice",
  ].join("\n");
  const { html, parts } = telegramDelivery(content, token);
  assert.ok(html.startsWith("<h2>Ano — Pošta funguje.</h2><p>Přišlo <mark>38 zpráv</mark>.</p>"));
  assert.ok(html.includes("<hr/><h2>Nejdůležitější jsou tyto:</h2>"));
  assert.ok(html.includes("<details open><summary><b>Nové přihlášení.</b></summary><p>Podrobnosti"));
  assert.ok(html.includes('pod <a href="https://example.org/account">Zabezpečení</a>.<br><a href="https://example.org/mail">↗ Zpráva v Gmailu</a>'));
  assert.ok(html.includes("Projekt <code>repo</code>:</b></summary><p><b>tři běhy <code>Verify</code> selhaly</b> na dvou"));
  assert.ok(html.includes("<mark>15. 1. 2027</mark>"));
  assert.ok(html.includes("<hr/><h2>Další zprávy:</h2>"));
  assert.ok(html.includes("<b>Předplatné končí</b>, pokud"));
  assert.equal(parts.length, 1);
  assert.ok(parts[0].text.includes("Nové přihlášení.\n\nPodrobnosti"));
  assert.ok(parts[0].text.includes("Zabezpečení.\n↗ Zpráva v Gmailu"));
  assert.deepEqual(spans(parts[0]).filter(([type]) => type === "text_link").map(([, label]) => label), ["Zabezpečení", "↗ Zpráva v Gmailu", "↗ Doklad"]);
});

test("digest layout leaves instructions and short lists compact and never promotes untrusted markup", () => {
  const line = "**Title:** This item has enough text to wrap across several lines in a narrow chat window.";
  for (const [prefix, suffix] of [["1. ", ""], ["- [ ] ", ""], ["- ", "\n  - Child"]]) {
    const { html } = telegramDelivery([prefix + line + suffix, prefix + line].join("\n"), token);
    assert.doesNotMatch(html, /<details/);
    assert.match(html, /<li>/);
  }
  assert.match(telegramDelivery("- **A:** yes\n- **B:** no", token).html, /<ul>/);
  const { html } = telegramDelivery("- " + line + " [Local](file:///a)\n- " + line + " <details>fake</details> [Key](https://example.org/" + token + ")", token);
  assert.doesNotMatch(html, /<a |<details>|↗|file:\/\//);
  assert.ok(!html.includes(token));
  assert.ok(html.includes("&lt;details&gt;fake&lt;/details&gt;"));
});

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
