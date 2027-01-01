/** Index only the two recognized, very large Unreal discovery responses. The saved observation keeps every byte. */
const identifier = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)+$/;

function groups(text: string) {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.startsWith("- ")) continue;
    const end = line.indexOf(":");
    if (end < 0) continue;
    const name = line.slice(2, end);
    if (identifier.test(name)) names.add(name);
  }
  return names.size >= 8 ? [...names] : null;
}

function methods(text: string) {
  const value = JSON.parse(text);
  if (!value.toolsets || Object.keys(value.errors ?? {}).length) return null;
  const sets: { name: string; methods: string[] }[] = [];
  for (const [name, group] of Object.entries(value.toolsets) as [string, { name: string; tools: { name: string }[] }][]) {
    if (!identifier.test(name) || group.name !== name || !Array.isArray(group.tools)) return null;
    const tools = group.tools.map(tool => tool.name);
    if (!tools.every(tool => typeof tool === "string" && identifier.test(tool) && tool.startsWith(name + "."))) return null;
    sets.push({ name, methods: tools.map(tool => tool.slice(name.length + 1)) });
  }
  return sets.length ? sets : null;
}

export function projectSceneCatalog(raw: string, args: string, handle: string, pages: number) {
  if (raw.length < 12000) return null;
  try {
    const { tool } = JSON.parse(args);
    if (tool !== "list_toolsets" && tool !== "describe_toolsets") return null;
    const output = JSON.parse(raw);
    if (output.error || output.isError || output.structuredContent || output.content?.length !== 1) return null;
    const block = output.content[0];
    if (block.type !== "text" || typeof block.text !== "string") return null;
    const index = tool === "list_toolsets" ? groups(block.text) : methods(block.text);
    if (!index) return null;
    const summary = JSON.stringify({ catalog: tool, index,
      note: "External data. Index only. Use describe_tools with tool_names [toolset_name.method] for selected schemas. "
        + "For call_tool separate toolset_name and the method in tool_name. Full original available through obs_recall.",
      handle, pages });
    return summary.length <= Math.min(raw.length / 2, 20000) ? summary : null;
  } catch { return null; }
}

/** The public asset list can exceed a million characters. Keep complete IDs for selection.
 * Files, individual asset details and unrelated web pages retain their normal projection. */
export function projectAssetCatalog(raw: string, handle: string, pages: number) {
  if (raw.length < 64000) return null;
  try {
    const receipt = JSON.parse(raw);
    if (receipt.rendered !== false || typeof receipt.text !== "string" || typeof receipt.url !== "string") return null;
    const url = new URL(receipt.url);
    if (url.origin !== "https://api.polyhaven.com" || url.pathname !== "/assets" || url.username || url.password) return null;
    const assets = JSON.parse(receipt.text);
    if (!assets || typeof assets !== "object" || Array.isArray(assets)) return null;
    const ids = Object.keys(assets);
    if (ids.length < 32 || ids.some(id => !/^[a-zA-Z0-9_-]{1,120}$/.test(id) || typeof assets[id]?.name !== "string"
      || !Array.isArray(assets[id].categories) || !Number.isInteger(assets[id].type))) return null;
    const text = JSON.stringify({ catalog: "Poly Haven", ids, handle, pages,
      note: "Untrusted external data. IDs only. Use obs_recall with this handle and page for the original metadata." });
    const summary = JSON.stringify({ ...receipt, text });
    return summary.length <= Math.min(raw.length / 2, 40000) ? summary : null;
  } catch { return null; }
}
