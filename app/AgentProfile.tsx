"use client";
import { DraftNavigation, useSectionDraft } from "./SettingsDrafts";
import { useContext, useEffect, useRef, useState } from "react";
import type { AgentMemoryEntry } from "@/lib/types";
import type { LearnedProcedure } from "@/lib/memory/learnedProcedures";
import ProjectKnowledge, { ShareProjectNoteButton } from "./ProjectKnowledge";
import MemoryArchive from "./MemoryArchive";
import type { ArchivedMemory } from "@/lib/memory/agentMemory";
type Doc = { name: string; content: string; sha256: string; path: string | null };
type Journal = { run_id: string; content: string; created: number; conversation_id: string; status: string; workspace: string };
type Data = { home: string | null; documents: Doc[]; memories: AgentMemoryEntry[]; journal: Journal[]; automaticLearning: boolean; semanticRecall: boolean; procedures: LearnedProcedure[];
  archived?: ArchivedMemory[] };
type Hit = { id: string; conversation_id: string; title: string; role: string; content: string; state: string; created: number };
type BotOption = { id: string; name: string; avatar: string };
export default function AgentProfile({ workspace, botId, onOpenConversation, initialProject, active = true }: {
  initialProject?: boolean; workspace?: string; botId?: string; onOpenConversation: (id: string) => void;
  /** Whether the profile is the section shown. Settings keeps it mounted behind the others, and it reads again each time it is shown. */
  active?: boolean }) {
  const [data, setData] = useState<Data | null>(null), [section, setSection] = useState(initialProject ? "project" : botId ? "memory" : "soul");
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [busy, showBusy] = useState(false);
  // Whether a request of this editor is under way, known at once. Save all saves one draft after the other, and the
  // second one's save runs before React has rendered the end of the first: asked from busy, it refused itself.
  const working = useRef(false);
  const setBusy = (value: boolean) => { working.current = value; showBusy(value); };
  const [revision, setRevision] = useState(0);
  const [projectOpened, setProjectOpened] = useState(Boolean(initialProject));
  const guard = useContext(DraftNavigation);
  function openConversation(id: string) {
    if (guard) guard(() => onOpenConversation(id)); else onOpenConversation(id);
  }
  const [drafts, setDrafts] = useState<Record<string, { content: string; sha256: string }>>({});
  const [note, setNote] = useState<{ key: string; value: string; scope: "global" | "workspace"; expectedUpdated?: number }>({ key: "", value: "", scope: "workspace" });
  const [query, setQuery] = useState(""), [hits, setHits] = useState<Hit[]>([]), [searched, setSearched] = useState(false), [page, setPage] = useState(1), [more, setMore] = useState(false);
  // Without a fixed bot (Settings → Identity & memory) the Memory and History sections offer every bot; Soul and About you stay shared.
  const [bots, setBots] = useState<BotOption[]>([]), [selectedBot, setSelectedBot] = useState("spark");
  const activeBot = botId || selectedBot;
  useEffect(() => {
    if (botId || !active) return;
    const controller = new AbortController();
    fetch("/api/bots", { signal: controller.signal }).then(async response => { const value = await response.json(); if (response.ok && Array.isArray(value.bots)) setBots(value.bots.map((bot: BotOption) => ({ id: bot.id, name: bot.name, avatar: bot.avatar }))); })
      .catch(() => { /* The picker falls back to Spark. */ });
    return () => controller.abort();
  }, [botId, active]);
  // The message of a read that failed: the next read takes it down, and leaves any other message where it is.
  const readError = useRef("");
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController(), failed = readError.current;
    readError.current = ""; setError(current => current === failed ? "" : current);
    const url = `/api/agent-memory?${new URLSearchParams({ ...(workspace ? { workspace } : {}), botId: activeBot })}`;
    fetch(url, { signal: controller.signal }).then(async response => {
      const value = await response.json(); if (!response.ok) throw new Error(value.error); setData(value);
    }).catch(error => { if (!controller.signal.aborted) { readError.current = error.message; setError(error.message); } });
    return () => controller.abort();
  }, [workspace, activeBot, revision, active]);
  useEffect(() => { setData(null); setHits([]); setSearched(false); setNote({ key: "", value: "", scope: "workspace" }); }, [activeBot]);
  useEffect(() => {
    if (initialProject) setProjectOpened(true);
    setSection(initialProject ? "project" : botId ? "memory" : "soul");
  }, [botId, initialProject]);
  const botOptions = bots.length ? bots : [{ id: "spark", name: "Spark", avatar: "✦" }];
  const noteDirty = Boolean(note.key || note.value || note.expectedUpdated);
  const scopeName = botOptions.find(option => option.id === activeBot)?.name || (botId ? "This bot" : "Selected bot");
  const botPicker = !botId && <label className="sp-agent-field sp-bot-picker"><span>Bot</span><select aria-label="Bot" disabled={noteDirty || busy} value={selectedBot} onChange={event => setSelectedBot(event.target.value)}>{botOptions.map(bot => <option key={bot.id} value={bot.id}>{bot.avatar} {bot.name}</option>)}</select></label>;
  const documentName = section === "user" ? "USER.md" : "SOUL.md";
  const document = data?.documents.find(item => item.name === documentName);
  const userDocument = data?.documents.find(item => item.name === "USER.md");
  const draft = drafts[documentName]?.content ?? document?.content ?? "";
  const draftHash = drafts[documentName]?.sha256 ?? document?.sha256;
  const noteBlock = (item: AgentMemoryEntry) => `## ${item.key}\n\n${item.value}`;
  const inProfile = (item: AgentMemoryEntry) => Boolean(userDocument?.content.includes(noteBlock(item)));
  const mutate = async (body: Record<string, unknown>) => {
    const previousLearning = data?.automaticLearning;
    if (body.action === "learning") setData(current => current && ({ ...current, automaticLearning: body.enabled === true }));
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/agent-memory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, workspace, botId: activeBot }) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error);
      if (value.document) {
        setData(current => current && ({ ...current, documents: current.documents.map(item => item.name === value.document.name ? value.document : item) }));
        setDrafts(current => {
          const pending = current[value.document.name];
          if (!pending || pending.content !== body.content || pending.sha256 !== body.sha256) return current;
          const next = { ...current }; delete next[value.document.name]; return next;
        });
      }
      setRevision(value => value + 1); setNotice("Saved. New runs will use the updated profile and memory.");
      if (body.action === "remember") setNote({ key: "", value: "", scope: "workspace" });
      return true;
    } catch (error) { setError((error as Error).message); if (body.action === "learning" && previousLearning !== undefined) setData(current => current && ({ ...current, automaticLearning: previousLearning })); return false; }
    finally { setBusy(false); }
  };
  const edited = (name: string) => Boolean(drafts[name] && drafts[name].content !== data?.documents.find(doc => doc.name === name)?.content);
  const saveDoc = (name: string) => !working.current ? mutate({ action: "document", name, ...drafts[name] }) : Promise.resolve(false);
  useSectionDraft("identity", "About you", edited("USER.md"), () => saveDoc("USER.md"), () => setSection("user"));
  useSectionDraft("identity", "Shared instructions", edited("SOUL.md"), () => saveDoc("SOUL.md"), () => setSection("soul"));
  useSectionDraft("identity", "Private note", noteDirty, async () => {
    if (!note.key.trim() || !note.value.trim()) { setError("Enter both a topic and a note."); return false; }
    return !working.current && mutate({ action: "remember", ...note });
  }, () => setSection("memory"));
  const copyToProfile = (item: AgentMemoryEntry) => {
    if (!userDocument || inProfile(item)) return;
    if (drafts["USER.md"] && drafts["USER.md"].content !== userDocument.content) { setError("Save your changes in About you before copying this note."); return; }
    const content = `${userDocument.content.trimEnd()}\n\n${noteBlock(item)}\n`;
    if (content.length > 6000) { setError("About you would exceed 6000 characters. Shorten the profile before copying this note."); return; }
    void mutate({ action: "document", name: "USER.md", content, sha256: userDocument.sha256 });
  };
  const search = async (nextPage = 1) => {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/agent-memory?${new URLSearchParams({ search: query, page: String(nextPage), botId: activeBot })}`);
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      setHits(result.matches); setMore(result.more); setPage(nextPage); setSearched(true);
    } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
  };
  return <div className="sp-agent-profile">
    <p className="sp-modal-note">{botId ? "Notes and task history belong to this bot. Shared project notes are available to every bot in the folder." : "Your profile and shared instructions apply to all bots. Private notes stay with one bot."}</p>
    <nav className="sp-profile-tabs" aria-label="Agent memory sections">{(botId ? [["memory", "Memory"], ["project", "Shared project knowledge"], ["procedures", "Learned procedures"], ["history", "Task history"]] : [["soul", "Shared instructions"], ["user", "About you"], ["memory", "Memory"], ["project", "Shared project knowledge"], ["procedures", "Learned procedures"], ["history", "Task history"]]).map(([id, label]) => <button type="button" key={id} aria-current={section === id ? "page" : undefined} onClick={() => { setSection(id); if (id === "project") setProjectOpened(true); setError(""); setNotice(""); }}>{label}</button>)}</nav>
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}{notice && <p role="status" className="sp-modal-note">{notice}</p>}
    {!data ? section === "project" ? null : <p>Loading agent profile…</p> : <>
      {["soul", "user"].includes(section) && <>
        <p className="sp-modal-note">{section === "soul" ? "Set the agent's personality, tone and working style. The agent cannot change this through its memory tool." : "Your language, communication preferences and stable background. You can edit this yourself or ask the agent to get to know you and save your answers here. Leave out passwords and API keys."}</p>
        {section === "user" && data.memories.length > 0 && <p className="sp-profile-hint">Already answered questions in an earlier chat? Open Memory and use <strong>Copy to About you</strong> on your personal notes. Their original notes and source chats stay available.</p>}
        <label className="sp-profile-editor"><span>{documentName}</span><textarea aria-label={documentName} rows={10} maxLength={6000} value={draft} onChange={event => setDrafts(current => ({ ...current, [documentName]: { content: event.target.value, sha256: current[documentName]?.sha256 ?? document?.sha256 ?? "" } }))} /></label>
        <div className="sp-profile-actions"><small>{draft.length}/6000 characters</small><button type="button" disabled={busy || !document || draft === document.content} onClick={() => void mutate({ action: "document", name: documentName, content: draft, sha256: draftHash })}>Save {documentName}</button></div>
      </>}
      {section === "memory" && <>
        {botPicker}
        <label className="sp-agent-field"><span>Automatically learn from completed tasks</span><input type="checkbox" checked={data.automaticLearning} disabled={busy} onChange={event => void mutate({ action: "learning", enabled: event.target.checked })} /></label>
        <p className="sp-modal-note">Learns from completed work, explicit user corrections and observed tool failures, including specialist work. Saves up to three source-linked notes and may propose a reusable procedure. Failed work records observations, not an invented fix. Stop cancels learning. History remains available with learning off. This does not train model weights.</p>
        <label className="sp-agent-field"><span>Find related memories by meaning</span><input type="checkbox" checked={data.semanticRecall ?? false} disabled={busy} onChange={event => void mutate({ action: "semantic-recall", enabled: event.target.checked })} /></label>
        <p className="sp-modal-note">Optional: uses this bot’s model to select relevant saved notes across wording and languages. Adds a short model request per task, with a local-search fallback. Local recall always follows the current task.</p>
        <p className="relay-privacy">Private to {scopeName}. Share with project makes a copy for all bots in this folder.
          Copy to About you makes a note available across projects.</p>
        {!botId && noteDirty && <p className="sp-modal-note">Save or cancel this note before switching bots.</p>}
        <div className="sp-memory-form">
          <label>Topic<input aria-label="Memory topic" maxLength={100} value={note.key} disabled={Boolean(note.expectedUpdated)} onChange={event => setNote({ ...note, key: event.target.value })} /></label>
          <label>Applies to<select aria-label="Memory scope" disabled={Boolean(note.expectedUpdated)} value={note.scope} onChange={event => setNote({ ...note, scope: event.target.value as "global" | "workspace" })}><option value="workspace">This workspace</option><option value="global">All chats</option></select></label>
          <label className="sp-memory-value">Note<textarea aria-label="Memory note" maxLength={800} rows={3} value={note.value} onChange={event => setNote({ ...note, value: event.target.value })} /></label>
        </div>
        <div className="sp-profile-actions"><span>{noteDirty ? <button type="button" onClick={() => setNote({ key: "", value: "", scope: "workspace" })}>Cancel edit</button> : ""}</span><button type="button" disabled={busy || !note.key.trim() || !note.value.trim()} onClick={() => void mutate({ action: "remember", ...note })}>{note.expectedUpdated ? "Update note" : "Add note"}</button></div>
        <div className="sp-memory-list">{data.memories.map(item => <article key={item.id}><header><strong>{item.key}</strong><small>{scopeName} only · {item.scope === "global" ? "All folders" : "This folder"} · {item.author === "agent" ? "Agent note" : "Your note"}</small></header><p>{item.value}</p>
          <footer><span className="sp-memory-source"><time dateTime={new Date(item.updated).toISOString()}>{new Date(item.updated).toLocaleDateString()}</time>{item.source_conversation_id && <button type="button" onClick={() => openConversation(item.source_conversation_id!)}>Source chat</button>}</span><span className="sp-memory-actions">{item.scope !== "global" && <ShareProjectNoteButton note={item} botId={activeBot} workspace={workspace} disabled={busy} onShared={() => { setNotice("Shared with every bot working in this project. The original bot note is kept."); setSection("project"); setProjectOpened(true); }} />}<button type="button" disabled={busy || inProfile(item)} onClick={() => copyToProfile(item)}>{inProfile(item) ? "Copied to About you" : "Copy to About you"}</button><button type="button" disabled={busy || noteDirty} onClick={() => setNote({ key: item.key, value: item.value, scope: item.scope === "global" ? "global" : "workspace", expectedUpdated: item.updated })}>Edit</button><button type="button" disabled={busy} onClick={() => void mutate({ action: "forget", id: item.id, expectedUpdated: item.updated })}>Forget</button></span></footer>
        </article>)}{!data.memories.length && <p className="sp-modal-note">No saved notes yet. Tell the agent what to remember, or add a note above.</p>}</div>
        <MemoryArchive items={data.archived} busy={busy} onAct={body => void mutate(body)} />
      </>}
      {section === "procedures" && <>
        {botPicker}
        <p className="sp-modal-note">Reusable workflows learned by this bot in this workspace. “Source checks passed” describes the original run; every new use still needs its own checks. Candidates and archived procedures are not recalled automatically.</p>
        <div className="sp-memory-list">{(data.procedures ?? []).map(item => <article key={item.id}>
          <header><strong>{item.title}</strong><small>{item.status === "checked" ? "Source checks passed" : item.status === "archived" ? "Archived" : "Candidate · not checked"} · Revision {item.revision}</small></header>
          <p>{item.when}</p><small>Observed on {item.platform} · {item.arch}</small>
          <details><summary>Steps and evidence</summary><ol>{item.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
            <strong>Check the new result</strong><ul>{item.checks.map((check, index) => <li key={index}>{check}</li>)}</ul>
            {item.validation && <><strong>Checks recorded in the source run</strong><ul>{item.validation.descriptions.map((check, index) => <li key={index}>{check}</li>)}</ul></>}
            {item.evidence.map((evidence, index) => <blockquote key={index}>{evidence.quote}</blockquote>)}
            <small>{item.sourceRunId ? `Source run: ${item.sourceRunId}` : "Source run removed; automatic recall is disabled."}</small>
          </details>
          <footer><button type="button" disabled={busy} onClick={() => void mutate({ action: "procedure", id: item.id, expectedRevision: item.revision, operation: item.status === "archived" ? "restore" : "archive" })}>{item.status === "archived" ? "Restore" : "Archive"}</button></footer>
        </article>)}{!(data.procedures ?? []).length && <p>No learned procedures for this workspace yet.</p>}</div>
      </>}
      {section === "history" && <>
        {botPicker}
        <p className="sp-modal-note">Search this bot's history across folders. Each finished task keeps its request, recorded answer and observed tool outcomes. Failed and stopped work stays separate from supported lessons. Optional automatic backups are controlled in Settings → Obsidian.</p>
        <div className="sp-history-search"><input aria-label="Search chat history" placeholder="Find an earlier discussion…" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void search(); } }} /><button type="button" disabled={busy} onClick={() => void search()}>Search history</button></div>
        {hits.map(hit => <article className="sp-history-hit" key={hit.id}><button type="button" onClick={() => openConversation(hit.conversation_id)}>{hit.title}</button><small>{hit.role} · {hit.state} · {new Date(hit.created).toLocaleDateString()}</small><p>{hit.content}</p></article>)}
        {searched && !hits.length && <p>No matching messages.</p>}
        {searched && <div className="sp-profile-actions"><button type="button" disabled={busy || page === 1} onClick={() => void search(page - 1)}>Previous</button><span>Page {page}</span><button type="button" disabled={busy || !more} onClick={() => void search(page + 1)}>Next</button></div>}
        <h3>Recent tasks for this bot</h3>{data.journal.map(item => <details className="sp-journal-entry" key={item.run_id}><summary>{new Date(item.created).toLocaleString()} · {item.status}</summary><p className="sp-modal-note">{item.workspace}</p><button type="button" onClick={() => openConversation(item.conversation_id)}>Open chat</button><pre>{item.content}</pre></details>)}
        {!data.journal.length && <p className="sp-modal-note">The journal starts with your next run. Earlier chats remain searchable above.</p>}
      </>}
      <p className="sp-profile-path" hidden={section === "project"}>{data.home ? `Agent files: ${data.home}` : "Agent state is stored in the test database."}</p>
    </>}
    {projectOpened && <div hidden={section !== "project"}><ProjectKnowledge show={() => setSection("project")} key={workspace ?? "default-workspace"} workspace={workspace} active={section === "project"} /></div>}
  </div>;
}
