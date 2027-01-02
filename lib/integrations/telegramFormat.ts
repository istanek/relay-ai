import type { Nodes, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { safeTelegramText, telegramParts, type TelegramEntity, type TelegramText } from "./telegramApi";
import { layoutTelegramDigest } from "./telegramDigest";

// Use the same Markdown dialect as chat. Telegram takes UTF-16 offsets, which are JS string indices.
// Explicit entities keep literal code, filenames and punctuation out of Telegram's markup parser.
const markdown = unified().use(remarkParse).use(remarkGfm).freeze();
type Style = Pick<TelegramEntity, "type" | "url">;

function webLink(url: string | undefined, token: string): Style | undefined {
  if (!url || url.includes("[redacted]") || safeTelegramText(url, token) !== url) return;
  try {
    const target = new URL(url);
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) return;
    if (safeTelegramText(target.href, token) === target.href) return { type: "text_link", url: target.href };
  } catch { /* A local or malformed destination leaves the visible label intact. */ }
}

// Never submit model-supplied HTML or media to Telegram. Only the tags below can reach the rich API.
const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function richHtml({ root, details }: ReturnType<typeof layoutTelegramDigest>, token: string, references: Map<string, string>) {
  function html(node: Nodes): string {
    const children = () => "children" in node ? node.children.map(html).join("") : "";
    switch (node.type) {
      case "text": case "html": return escapeHtml(node.value).replaceAll("\n", "<br>");
      case "break": return "<br>";
      case "thematicBreak": return "<hr/>";
      case "paragraph": return "<p>" + children() + "</p>";
      case "heading": return "<h" + node.depth + ">" + children() + "</h" + node.depth + ">";
      case "strong": {
        const [part] = node.children;
        if (details.size && node.children.length === 1 && part.type === "text" && /^\d[^\n]{0,23}$/u.test(part.value)) {
          return "<mark>" + children() + "</mark>";
        }
        return "<b>" + children() + "</b>";
      }
      case "emphasis": return "<i>" + children() + "</i>";
      case "delete": return "<s>" + children() + "</s>";
      case "inlineCode": return "<code>" + escapeHtml(node.value) + "</code>";
      case "code": {
        const lang = node.lang && /^[a-z0-9_+-]{1,32}$/i.test(node.lang) ? ' class="language-' + node.lang + '"' : "";
        return "<pre><code" + lang + ">" + escapeHtml(node.value) + "</code></pre>";
      }
      case "link": case "linkReference": case "image": case "imageReference": {
        const url = webLink("url" in node ? node.url : references.get(node.identifier), token)?.url;
        const label = "alt" in node ? escapeHtml(node.alt || "Image") : children();
        return url ? '<a href="' + escapeHtml(url) + '">' + label + "</a>" : label;
      }
      case "list": return node.ordered ? '<ol start="' + (node.start ?? 1) + '">' + children() + "</ol>" : "<ul>" + children() + "</ul>";
      case "listItem": {
        const box = node.checked == null ? "" : '<input type="checkbox"' + (node.checked ? " checked" : "") + ">";
        return "<li>" + box + children() + "</li>";
      }
      case "blockquote": {
        const paragraphs = node.children.map(child => child.type === "paragraph" ? child.children.map(html).join("") : html(child));
        return "<blockquote>" + paragraphs.join("<br><br>") + "</blockquote>";
      }
      case "table": return "<table bordered striped>" + node.children.map((row, i) => {
        const tag = i ? "td" : "th";
        return "<tr>" + row.children.map(cell => "<" + tag + ">" + html(cell) + "</" + tag + ">").join("") + "</tr>";
      }).join("") + "</table>";
      case "footnoteReference": return "[" + escapeHtml(node.identifier) + "]";
      case "footnoteDefinition": return "[" + escapeHtml(node.identifier) + "] " + children();
      default: return children();
    }
  }
  let result = "";
  for (let i = 0; i < root.children.length; i++) {
    const node = root.children[i], body = root.children[i + 1];
    if (node.type === "heading" && details.has(node) && body?.type === "paragraph") {
      result += "<details open><summary><b>" + node.children.map(html).join("") + "</b></summary>" + html(body) + "</details>";
      i++;
    } else result += html(node);
  }
  return result;
}

function render(root: Root, token: string, references: Map<string, string>) {
  let text = "";
  const entities: TelegramEntity[] = [];

  // Adjacent runs never overlap, including code inside a bold heading or a link.
  function append(value: string, style?: Style) {
    if (!value) return;
    if (style) {
      const first = value.trimStart(), length = first.trimEnd().length;
      if (length) entities.push({ ...style, offset: text.length + value.length - first.length, length });
    }
    text += value;
  }

  function visit(node: Nodes, style?: Style, depth = 0) {
    switch (node.type) {
      case "text": case "html": return append(node.value, style);
      case "inlineCode": return append(node.value, { type: "code" });
      case "code": return append(node.value, { type: "pre" });
      case "break": return append("\n");
      case "thematicBreak": return append("────────");
      case "definition": return;
      case "footnoteReference": return append("[" + node.identifier + "]");
      case "image": case "imageReference": {
        const url = node.type === "image" ? node.url : references.get(node.identifier);
        return append(node.alt || "Image", webLink(url, token));
      }
      case "heading": case "strong": if (style?.type !== "text_link") style = { type: "bold" }; break;
      case "emphasis": if (style?.type !== "text_link") style = { type: "italic" }; break;
      case "delete": if (style?.type !== "text_link") style = { type: "strikethrough" }; break;
      case "link": case "linkReference": {
        const url = node.type === "link" ? node.url : references.get(node.identifier);
        if (node.children.length === 1 && node.children[0].type === "text" && node.children[0].value === url) {
          return append(url, style);
        }
        style = webLink(url, token) ?? style;
        break;
      }
      case "list":
        node.children.forEach((item, index) => {
          if (index) append("\n");
          const marker = node.ordered ? (node.start ?? 1) + index + ". " : "• ";
          append("  ".repeat(depth) + (item.checked == null ? marker : item.checked ? "☑ " : "☐ "));
          visit(item, style, depth + 1);
        });
        return;
      case "tableRow": case "table": break;
      case "blockquote": append("│ "); break;
      case "footnoteDefinition": append("[" + node.identifier + "] "); break;
    }
    if (!("children" in node)) return;
    const separator = node.type === "root" || node.type === "blockquote" ? "\n\n"
      : node.type === "table" || node.type === "listItem" ? "\n" : node.type === "tableRow" ? "  |  " : "";
    let hasContent = false;
    for (const child of node.children) {
      if (child.type === "definition") continue;
      if (hasContent) append(separator);
      visit(child, style, depth);
      hasContent = true;
    }
  }
  visit(root);
  return { text, entities };
}

export function telegramDelivery(answer: string, token: string): { parts: TelegramText[]; html?: string } {
  const safe = safeTelegramText(answer, token);
  const plain = () => ({ parts: telegramParts(safe, token).map(text => ({ text })) });
  try {
    const parsed = markdown.parse(safe), references = new Map<string, string>();
    for (const node of parsed.children) if (node.type === "definition") references.set(node.identifier, node.url);
    const layout = layoutTelegramDigest(parsed, node => {
      const url = node.type === "link" ? node.url : node.type === "linkReference" ? references.get(node.identifier) : undefined;
      return Boolean(webLink(url, token));
    });
    const { root } = layout;
    const { text, entities } = render(root, token, references);
    if (!text.trim()) return plain();
    // A character reference or split Markdown span could have reconstructed a masked value.
    const clean = safeTelegramText(text, token);
    let at = 0, first = 0;
    const parts = telegramParts(clean, token).map(part => {
      const start = clean.indexOf(part, at);
      at = start + part.length;
      const spans: TelegramEntity[] = [];
      while (first < entities.length && entities[first].offset + entities[first].length <= start) first++;
      if (clean === text && start >= 0) {
        for (let i = first; i < entities.length && entities[i].offset < at; i++) {
          const entity = entities[i], offset = Math.max(start, entity.offset);
          const length = Math.min(at, entity.offset + entity.length) - offset;
          if (length > 0) spans.push({ ...entity, offset: offset - start, length });
        }
      }
      return spans.length ? { text: part, entities: spans } : { text: part };
    });
    // A single short paragraph needs no block formatting. Rich replies retain the ordinary parts for older servers.
    const simple = root.children.length === 1 && root.children[0].type === "paragraph" && root.children[0].children.every(n => n.type === "text");
    if (simple || clean !== text) return { parts };
    const html = richHtml(layout, token, references);
    return html && safeTelegramText(html, token) === html ? { parts, html } : { parts };
  } catch { return plain(); }
}

export function telegramAnswerParts(answer: string, token: string) {
  return telegramDelivery(answer, token).parts;
}
