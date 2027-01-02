import type { Heading, List, Paragraph, PhrasingContent, Root, RootContent, Text } from "mdast";

type Inline = PhrasingContent[];
const text = (value: string): Text => ({ type: "text", value });
const paragraph = (children: Inline): Paragraph => ({ type: "paragraph", children });
const heading = (depth: 2 | 3, children: Inline): Heading => ({ type: "heading", depth, children });
const label = /^([^:\n]{2,48}:)\s+/u;

// Keep ordinary lists, checklists, nested items and step numbers intact. A digest has
// several labelled entries with substantial bodies, each in a single paragraph.
function entries(list: List): Paragraph[] | undefined {
  if (list.ordered || list.children.length < 2) return;
  const items: Paragraph[] = [];
  let labelled = 0, length = 0;
  for (const item of list.children) {
    const [p] = item.children;
    if (item.checked != null || item.children.length !== 1 || p.type !== "paragraph") return;
    const first = p.children[0];
    if (first?.type === "strong" || (first?.type === "text" && label.test(first.value))) labelled++;
    for (const child of p.children) {
      if (child.type === "text") length += child.value.length;
      if (child.type === "strong") for (const part of child.children) if (part.type === "text") length += part.value.length;
    }
    items.push(p);
  }
  if (labelled >= 2 && labelled * 2 >= items.length && length >= items.length * 52) return items;
}

// Split only at a visible boundary. Bold words in the middle of a sentence stay with it.
function splitTitle(line: Inline): [Inline, Inline] | undefined {
  const [first, next, ...rest] = line;
  if (first?.type === "text") {
    const match = label.exec(first.value);
    if (match) return [[text(match[1])], [text(first.value.slice(match[0].length)), ...line.slice(1)]];
  }
  if (first?.type !== "strong") return;
  const last = first.children.at(-1);
  if (!next || next.type === "break") return [first.children, rest];
  if (next.type !== "text") return;
  const punctuation = /^([.!?:])(?:\s+|$)/u.exec(next.value);
  if (punctuation) return [[...first.children, text(punctuation[1])], [text(next.value.slice(punctuation[0].length)), ...rest]];
  const dash = /^\s+[-—–]\s+/u.exec(next.value);
  if (dash) return [first.children, [text(next.value.slice(dash[0].length)), ...rest]];
  if (last?.type === "text" && /[.!?:]$/u.test(last.value) && /^\s/u.test(next.value)) {
    return [first.children, [text(next.value.trimStart()), ...rest]];
  }
  // The label may itself contain a code span, e.g. **Project `repo`: build failed**.
  for (const [index, part] of first.children.entries()) {
    if (part.type !== "text") continue;
    const match = /^([^:\n]{0,48}:)\s+(.+)$/u.exec(part.value);
    if (!match) continue;
    const title = [...first.children.slice(0, index), text(match[1])];
    const children = [text(match[2]), ...first.children.slice(index + 1)];
    return [title, [{ type: "strong", children }, ...line.slice(1)]];
  }
}

// Only a detached citation at the end of a sentence gets a separate source line.
// A link inside the sentence still reads as part of the sentence.
function sourceLine(body: Inline, isWebLink: (node: PhrasingContent) => boolean): Inline {
  const link = body.at(-1), before = body.at(-2);
  if (!link || (link.type !== "link" && link.type !== "linkReference") || !isWebLink(link)) return body;
  if (before?.type !== "text" || !/(?:[.!?]\s+|\n\s*)$/u.test(before.value)) return body;
  const [first, ...rest] = link.children;
  const line: Inline = first?.type === "text"
    ? [{ ...link, children: [text("↗ " + first.value), ...rest] }]
    : [text("↗ "), link];
  return [...body.slice(0, -2), text(before.value.trimEnd()), { type: "break" }, ...line];
}

function introduction(p: Paragraph, start: boolean): RootContent[] {
  const blocks: RootContent[] = [];
  let line = p.children;
  if (start) {
    const prefix = line[0]?.type === "text" && /^.{1,14}[-–—]\s+$/u.test(line[0].value) ? 1 : 0;
    const title = splitTitle(line.slice(prefix));
    if (title && line[prefix]?.type === "strong") {
      blocks.push(heading(2, [...line.slice(0, prefix), ...title[0]]));
      line = title[1];
    }
  }
  const last = line.at(-1);
  const section = last?.type === "text" && /(?:^|(?<=[.!?])\s+|\n)([^.!?:\n]{2,64}:)\s*$/u.exec(last.value);
  if (last?.type === "text" && section && (section.index > 0 || line.length === 1)) {
    const summary = last.value.slice(0, section.index).trimEnd();
    if (summary || line.length > 1) blocks.push(paragraph([...line.slice(0, -1), text(summary)]));
    if (!start || blocks.length) blocks.push({ type: "thematicBreak" });
    blocks.push(heading(2, [text(section[1].trim())]));
  } else if (line.length === 1 && line[0].type === "strong") blocks.push(heading(2, line[0].children));
  else if (line.some(part => part.type !== "text" || part.value.trim())) blocks.push(paragraph(line));
  return blocks;
}

/** Both Telegram representations use these same blocks. Desktop Markdown stays untouched. */
export function layoutTelegramDigest(root: Root, isWebLink: (node: PhrasingContent) => boolean) {
  const blocks: RootContent[] = [];
  const details = new Set<Heading>();
  for (const [index, node] of root.children.entries()) {
    const items = node.type === "list" && entries(node);
    if (!items) { blocks.push(node); continue; }
    const previous = blocks.at(-1);
    if (previous?.type === "paragraph" && previous === root.children[index - 1]) {
      blocks.pop();
      blocks.push(...introduction(previous, !blocks.length));
    }
    for (const item of items) {
      const title = splitTitle(item.children);
      const body = sourceLine(title ? title[1] : item.children, isWebLink);
      const hasBody = body.some(part => part.type !== "text" || part.value.trim());
      if (title) {
        const head = heading(3, title[0]);
        blocks.push(head);
        if (hasBody) details.add(head);
      }
      if (hasBody) blocks.push(paragraph(body));
    }
  }
  return { root: { ...root, children: blocks }, details };
}
