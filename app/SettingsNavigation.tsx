"use client";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

const groups = [
  ["Models & services", [
    ["connections", "Connections", "model provider API server Ollama OpenAI Claude Anthropic OpenRouter Gemini LM Studio NVIDIA local network Tailscale keys"],
    ["local", "Local models", "install download hardware llama.cpp GGUF Safetensors Hugging Face vLLM runtime GPU server context advanced"],
    ["images", "Image generator", "generate artwork resolution size OpenAI images picture"],
    ["speech", "Voice", "dictation transcription microphone speech whisper read aloud ElevenLabs OpenAI playback Windows"],
    ["search", "Search", "web X Twitter DuckDuckGo Ollama Brave Serper Google SearXNG"]
  ]],
  ["Agent work", [
    ["agent", "Agent", "approvals commands permissions ask auto limits runtime attachments development tokens context summaries history automation hybrid cloud consultation verification"],
    ["services", "Answer checks", "Jev TypeSafe verification review questions routing suggestions decisions model"],
    ["identity", "Identity & memory", "about you SOUL.md USER.md project shared knowledge folder notes profile personal learned procedures history"],
    ["skills", "Skills", "add import instructions requirements tools extensions"]
  ]],
  ["Integrations", [
    ["google", "Google Workspace", "accounts permissions mail Gmail Drive calendar documents sign in OAuth access"],
    ["mcp", "MCP servers", "accounts and MCP tools connections external services OAuth HTTP stdio SSE"],
    ["telegram", "Telegram", "remote chat bot phone pair gateway messages"],
    ["obsidian", "Obsidian", "vault markdown export snapshots history backup"]
  ]],
  ["Application", [
    ["appearance", "Appearance", "theme dark light system black gradient background color"],
    ["transfer", "Import & export", "bots tasks transfer portable Fixer USB keys migration"],
    ["backups", "Backup & restore", "recover database chats deletion adjustments undo"],
    ["diagnostics", "Diagnostics", "support logs health report speed usage error"],
    ["about", "About", "Relay version release guide features changelog updates help"]
  ]]
] as const;
export const sections = groups.flatMap(([, items]) => [...items] as readonly (readonly string[])[]);

type Props = {
  tab: string; unsaved: Set<string>; select: (id: string) => void; back: () => void; disabled: boolean;
};

export function SettingsNavigation({ tab, unsaved, select, back, disabled }: Props) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().trim().split(/\s+/);
  const filtered = groups.map(([group, entries]) => ({
    group, entries: entries.filter(row => words.every(word => (row.join(" ") + " " + group).toLowerCase().includes(word)))
  })).filter(group => group.entries.length);
  const choose = (id: string) => { setQuery(""); select(id); };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape" && query) {
      event.preventDefault(); event.stopPropagation(); setQuery("");
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing && filtered.length) {
      event.preventDefault();
      const exact = sections.find(([, label]) => label.toLowerCase() === query.toLowerCase().trim());
      choose(exact?.[0] ?? filtered[0].entries[0][0]);
    }
  };
  return <nav className="sp-settings-tabs relay-settings-nav" aria-label="Settings sections">
    <button className="relay-back" type="button" onClick={back} disabled={disabled}>
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M17 10H3m6-6-6 6 6 6"/>
      </svg>Back to chat
    </button>
    <h1>Settings</h1>
    <input type="search" aria-label="Search settings" value={query} placeholder="Search settings"
      disabled={disabled} onKeyDown={key} onChange={event => setQuery(event.target.value)} />
    <select aria-label="Settings section" value={query ? "" : tab} onChange={event => choose(event.target.value)} disabled={disabled || !filtered.length}>
      {query && <option disabled value="">{filtered.length ? "Choose a result" : "No results"}</option>}
      {filtered.map(({ group, entries }) => <optgroup key={group} label={group}>
        {entries.map(([id, label]) => <option key={id} value={id}>{label}{unsaved.has(id) ? " •" : ""}</option>)}
      </optgroup>)}
    </select>
    <div className="relay-nav-list">
      {filtered.map(({ group, entries }) => <div key={group}>
        <h3>{group}</h3>
        {entries.map(([id,label]) => <button key={id} type="button" disabled={disabled}
          aria-current={tab === id ? "page" : undefined} data-unsaved={unsaved.has(id) || undefined} onClick={() => choose(id)}>
          {label}{unsaved.has(id) && <span className="sp-settings-unsaved">
            <span aria-hidden="true"> •</span><span className="sp-visually-hidden"> (unsaved changes)</span>
          </span>}
        </button>)}
      </div>)}
      {!filtered.length && <p role="status">No results. Try a service or feature name.</p>}
    </div>
  </nav>;
}

/** Keep mounted while switching sections so a file selection, password or text selection never needs serialization. */
export function SettingsPane({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useLayoutEffect(() => { if (active) setVisited(true); }, [active]);
  if (!visited && !active) return null;
  return <div hidden={!active} className="relay-settings-pane">{children}</div>;
}

export function useSectionPosition(tab: string) {
  const area = useRef<HTMLFieldSetElement>(null);
  const positions = useRef(new Map<string, number>());
  const fields = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  useLayoutEffect(() => {
    const body = area.current;
    if (!body) return;
    const field = fields.current.get(tab);
    if (field && field.isConnected) field.focus({ preventScroll: true });
    body.scrollTop = positions.current.get(tab) ?? 0;
  }, [tab]);
  return {
    ref: area,
    onScroll: () => { if (area.current) positions.current.set(tab, area.current.scrollTop); },
    onFocusCapture: ({ target }: { target: EventTarget }) => {
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) fields.current.set(tab, target);
      else fields.current.delete(tab);
    }
  };
}
