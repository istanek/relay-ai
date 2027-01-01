"use client";
import { useSectionDraft } from "./SettingsDrafts";
import { reportSettingsStep } from "@/lib/client/settingsDraft";
import { useEffect, useState } from "react";
import type { SkillCompatibility } from "@/lib/tools/skillCompatibility";

type Server = { sameLocalServer?: string; id: string; name: string; enabled: boolean; transport: "stdio" | "http" | "sse"; url: string; command: string; args: string[]; cwd: string; tokenConfigured?: boolean; envNames?: string[]; status?: string; tools?: number; error?: string; requiredEnv?: string[]; publicEnv?: string[]; publicEnvValues?: Record<string, string>; authentication?: "none" | "bearer" | "oauth"; sourceUrl?: string; missing?: string[]; oauth?: boolean;
  oauthSignedIn?: boolean; authorization?: { status: "pending" | "exchanging" | "connected" | "cancelled" | "expired" | "error"; error?: string } | null };
/** What the latest OAuth sign-in of a server is doing; the browser does the signing in. */
const SIGN_IN_STATE: Record<string, string> = { pending: "Waiting for you to finish signing in in your browser…", exchanging: "Finishing sign-in…", connected: "Signed in.", cancelled: "Sign-in was cancelled.", expired: "Sign-in expired. Choose Sign in to try again." };
type Skill = { id: string; name: string; description: string; path: string; enabled: boolean; error: string; compatibility: SkillCompatibility | null; canDeleteFiles?: boolean };
type Data = { servers: Server[]; skills: Skill[]; skillsHome: string; canBrowse: boolean };
// lib/security/secretValues.ts: where a saved key stands in a server's URL or arguments; the key itself never reaches this page.
const SAVED_KEY = /saved-secret-[0-9a-f]{8}/, SAVED_KEY_NOTE = "saved-secret-… stands for a key saved for this server. Leave it where it is to keep the key, or type the key over it to replace it.";
/** What a saved server connects with, in one line: its command as the form shows it, or its address. */
function connectionLine(server: Server, args: string) {
  let shown: unknown = []; try { shown = JSON.parse(args); } catch { /* The line then shows the command alone. */ }
  const text = server.transport === "stdio" ? [server.command, ...(Array.isArray(shown) ? shown.map(String) : [])].join(" ").trim() : server.url;
  return text.length > 72 ? `${text.slice(0, 71)}…` : text;
}
const emptyServer = (): Server => ({ id: `mcp_${Date.now().toString(36)}`, name: "", enabled: true, transport: "http", url: "", command: "", args: [], cwd: "" });

export default function IntegrationsSettings({ section, active = true }: { section: "mcp" | "skills"; active?: boolean }) {
  const [data, setData] = useState<Data | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [server, setServer] = useState<Server | null>(null), [args, setArgs] = useState("[]"), [env, setEnv] = useState(""), [token, setToken] = useState(""), [removeToken, setRemoveToken] = useState(false);
  const [requiredValues, setRequiredValues] = useState<Record<string, string>>({}), [publicValues, setPublicValues] = useState<Record<string, string>>({});
  // What a saved server connects with rarely changes, so its editor shows the name, the switch and the keys, and keeps
  // the rest folded. A server being added has nothing to fold yet.
  const [baseline, setBaseline] = useState("");
  const [remove, setRemove] = useState("");
  const [connection, setConnection] = useState(true);
  const [path, setPath] = useState(""), [content, setContent] = useState(""), [mode, setMode] = useState("folder"), [preview, setPreview] = useState<{ id: string; file: string; content: string } | null>(null);
  const [expandedSkills, setExpandedSkills] = useState<string[]>([]), [removingSkill, setRemovingSkill] = useState<string | null>(null);
  const [showSkillImport, setShowSkillImport] = useState(false);
  async function refresh() { const response = await fetch("/api/integrations"); const value = await response.json(); if (!response.ok) throw new Error(value.error); setData(value); }
  useEffect(() => { if (!active) return; void refresh().catch(error => setError(error.message)); const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh().catch(() => {}); }, 5000); return () => clearInterval(timer); }, [active]);
  async function action(body: Record<string, unknown>) {
    setBusy(true); setError(""); setNotice("");
    try { const response = await fetch("/api/integrations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const value = await response.json(); if (!response.ok) throw new Error(value.error);
      reportSettingsStep(value);
      if (value.servers) setData(value); return value;
    } catch (error) { setError((error as Error).message); return null; } finally { setBusy(false); }
  }
  // Credentials start blank and a blank keeps them; a setting starts at its value, which is the point of showing it.
  function edit(item: Server) {
    setBaseline(JSON.stringify([item, JSON.stringify(item.args), item.publicEnvValues ?? {}]));
    setServer(item); setArgs(JSON.stringify(item.args)); setEnv(""); setToken(""); setRequiredValues({}); setPublicValues({ ...item.publicEnvValues }); setRemoveToken(false); setNotice("");
    setConnection(!data?.servers.some(saved => saved.id === item.id));
  }
  async function showSkill(id: string, file = "SKILL.md") { const result = await action({ action: "read-skill", id, file }); if (result) setPreview({ id, file, content: result.content }); }
  async function toggleSkill(skill: Skill, enabled: boolean) {
    setData(current => current && ({ ...current, skills: current.skills.map(item => item.id === skill.id ? { ...item, enabled } : item) }));
    if (!await action({ action: "toggle-skill", id: skill.id, enabled })) setData(current => current && ({ ...current, skills: current.skills.map(item => item.id === skill.id ? skill : item) }));
  }
  async function saveServer() {
    if (!server || busy) return false;
    try {
      const value = await action({ action: "save-mcp", server: { ...server, args: JSON.parse(args), ...(env.trim() ? { env: JSON.parse(env) } : {}), envPatch: { ...publicValues, ...requiredValues }, token, removeToken } });
      if (value) { setServer(null); setToken(""); setEnv(""); setRequiredValues({}); setPublicValues({}); setNotice("Server saved. Connect to check its tools."); }
      return Boolean(value);
    } catch { setConnection(true); setError("Arguments must be a JSON array; environment must be a JSON object."); return false; }
  }
  const changed = Boolean(server && (JSON.stringify([server, args, publicValues]) !== baseline
    || env || token || removeToken || Object.values(requiredValues).some(Boolean)));
  useSectionDraft("mcp", "MCP server", changed, saveServer);
  const ready = data?.skills.filter(skill => skill.enabled && !skill.error && skill.compatibility?.status !== "blocked").length;
  useSectionDraft("skills", "Skill import", Boolean(path || content), async () => {
    setShowSkillImport(true);
    setError("Review and add the skill here, or clear the import before leaving.");
    return false;
  });
  return <fieldset className="sp-integration-settings" disabled={busy}>
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}{notice && <p role="status" className="sp-modal-note">{notice}</p>}
    {section === "mcp" ? <>
      <p className="sp-modal-note">Give bots access to external tools. Each call shares its arguments with that server. Disable a server in Edit, or remove it here.</p>
      <details className="sp-help-details"><summary>Other ways to connect</summary><p className="sp-modal-note">You can also ask in chat: “Install this MCP server” and include its documentation link. The agent adds it here and checks the connection. npx and uvx servers can prepare their runtimes automatically; enter any required keys here.</p></details>
      <div className="sp-integration-actions"><button type="button" disabled={changed} onClick={() => edit(emptyServer())}>Add MCP server</button><button type="button" onClick={() => void refresh().catch(error => setError(error.message))}>Refresh status</button></div>
      {data?.servers.map(item => <article className="sp-integration-card" key={item.id}><header><div><strong>{item.name}</strong><small>{item.transport} · {item.status === "needs_credentials" ? "Needs credentials" : item.status === "needs_oauth" ? "Needs sign-in" : item.status} · {item.tools} tools</small></div><span>{item.enabled ? "Enabled" : "Disabled"}</span></header>{item.error && <p className="sp-modal-warn">{item.error}</p>}
        {item.sameLocalServer && <p className="sp-modal-note">Same local address as {item.sameLocalServer}. The agent sees one entry for this connection.</p>}
        {!!item.missing?.length && <p className="sp-modal-note">Required: {item.missing.join(", ")}. Choose Edit to enter these on this device.</p>}
        {item.oauth && !item.authorization && <p className="sp-modal-note">This server uses OAuth. Sign in opens its sign-in page in your browser; Relay registers itself with the server and keeps the tokens encrypted on this device.</p>}
        {item.authentication === "oauth" && item.authorization && (item.authorization.status === "error" ? <p className="sp-modal-warn">{item.authorization.error}</p> : <p role="status" className="sp-modal-note">{SIGN_IN_STATE[item.authorization.status]}</p>)}
        {item.sourceUrl && <p className="sp-modal-note"><a href={item.sourceUrl} target="_blank" rel="noreferrer">Setup documentation</a></p>}
        <div className="sp-integration-actions"><button type="button" disabled={changed} onClick={() => edit(item)}>Edit</button>
          {item.authentication === "oauth" && item.transport !== "stdio" && (["pending", "exchanging"].includes(item.authorization?.status ?? "")
            ? <button type="button" onClick={() => void action({ action: "mcp-oauth-cancel", id: item.id })}>Cancel sign-in</button>
            : item.oauthSignedIn ? <button type="button" onClick={async () => { const result = await action({ action: "mcp-oauth-signout", id: item.id }); if (result) setNotice(result.revoked ? "Signed out. The server revoked the sign-in." : "Signed out on this device."); }}>Sign out</button>
            : <button type="button" onClick={async () => { if (await action({ action: "mcp-oauth-start", id: item.id })) setNotice("Finish signing in in your browser, then return here."); }}>Sign in</button>)}
          <button type="button" disabled={!item.enabled || !!item.missing?.length || item.oauth} onClick={async () => { const result = await action({ action: "test-mcp", id: item.id }); if (result) setNotice(result.tools.length ? `Connected: ${result.tools.map((tool: { name: string }) => tool.name).join(", ")}` : "Connected. No tools advertised."); }}>Connect / refresh tools</button><button type="button" disabled={changed} onClick={() => setRemove(item.id)}>Remove</button></div>
        {remove === item.id && <div className="sp-integration-actions">
          <span>Remove {item.name} and its connection settings?</span>
          <button type="button" onClick={() => setRemove("")}>Keep server</button>
          <button type="button" disabled={changed} onClick={async () => {
            if (await action({ action: "remove-mcp", id: item.id })) {
              if (server?.id === item.id) setServer(null);
              setRemove("");
            }
          }}>Remove server</button>
        </div>}
      </article>)}
      {server && <div className="sp-integration-card sp-agent-fields">
        <label className="sp-agent-field"><span>Server name</span><input value={server.name} onChange={event => setServer({ ...server, name: event.target.value })} /></label>
        <label className="sp-agent-field"><span>Enabled for agent</span><input type="checkbox" checked={server.enabled} onChange={event => setServer({ ...server, enabled: event.target.checked })} /></label>
        <details className="sp-advanced" open={connection} onToggle={event => setConnection(event.currentTarget.open)}>
          <summary>Connection details{!connection && connectionLine(server, args) ? `: ${connectionLine(server, args)}` : ""}</summary>
          <label className="sp-agent-field"><span>Transport</span><select aria-label="Transport" value={server.transport} onChange={event => setServer({ ...server, transport: event.target.value as Server["transport"] })}><option value="http">Streamable HTTP</option><option value="stdio">Local process (stdio)</option><option value="sse">Legacy SSE</option></select></label>
          {server.transport === "stdio" ? <>
            <label className="sp-agent-field"><span>Executable</span><input placeholder="node, npx.cmd, uvx, or an absolute executable path" value={server.command} onChange={event => setServer({ ...server, command: event.target.value })} /></label>
            <label className="sp-agent-field"><span>Arguments (JSON array)</span><input value={args} onChange={event => setArgs(event.target.value)} /></label>
            <label className="sp-agent-field"><span>Working directory (optional)</span><input value={server.cwd} onChange={event => setServer({ ...server, cwd: event.target.value })} /></label>
            <label className="sp-agent-field"><span>Environment (JSON object; typing here replaces every saved value, blank keeps them)</span><textarea spellCheck={false} autoComplete="off" value={env} placeholder={server.envNames?.length ? `Saved: ${server.envNames.join(", ")}` : '{"API_KEY":"…"}'} onChange={event => setEnv(event.target.value)} /></label>
            <p className="sp-modal-note">Only add a server you trust. Connecting launches its executable. It runs with your account's permissions. Put keys in Environment, which the desktop app stores encrypted. A key in the arguments after a flag such as --api-key or --token, in NAME_KEY=… or in an Authorization header is kept the same way. One inside a plain URL argument is not recognised and stays plain text: for a remote server, add its URL as Streamable HTTP instead.</p>
            {SAVED_KEY.test(args) && <p className="sp-modal-note">{SAVED_KEY_NOTE}</p>}
          </> : <>
            <label className="sp-agent-field"><span>Authentication</span><select aria-label="MCP authentication" value={server.authentication || "none"} onChange={event => setServer({ ...server, authentication: event.target.value as Server["authentication"] })}><option value="none">No required authentication</option><option value="bearer">Bearer token</option><option value="oauth">OAuth sign-in</option></select></label>
            <label className="sp-agent-field"><span>MCP URL</span><input placeholder="https://server.example/mcp" value={server.url} onChange={event => setServer({ ...server, url: event.target.value })} /></label>
            {SAVED_KEY.test(server.url) && <p className="sp-modal-note">{SAVED_KEY_NOTE}</p>}
          </>}
        </details>
        {server.transport !== "stdio" && <>
          <label className="sp-agent-field"><span>Bearer token</span><input type="password" autoComplete="new-password" value={token} placeholder={server.tokenConfigured ? "Saved · enter to replace" : "Optional"} onChange={event => setToken(event.target.value)} /></label>
          {server.tokenConfigured && <label className="sp-agent-field"><span>Remove saved token</span><input type="checkbox" checked={removeToken} onChange={event => setRemoveToken(event.target.checked)} /></label>}
        </>}
        {!!server.publicEnv?.length && <div className="sp-agent-fields"><h3>Server settings</h3><p className="sp-modal-note">Plain settings this server reads, such as the address it talks to. Blank fields keep the saved value.</p>{server.publicEnv.map(name => <label className="sp-agent-field" key={name}><span>{name}</span><input autoComplete="off" spellCheck={false} aria-label={`MCP ${name}`} value={publicValues[name] ?? ""} placeholder={server.publicEnvValues?.[name] || "Not set"} onChange={event => setPublicValues(current => ({ ...current, [name]: event.target.value }))} /></label>)}</div>}
        {!!server.requiredEnv?.length && <div className="sp-agent-fields"><h3>Required server credentials</h3><p className="sp-modal-note">Values stay in this app's local configuration. Blank fields keep saved values.</p>{server.requiredEnv.map(name => <label className="sp-agent-field" key={name}><span>{name}</span><input type="password" autoComplete="new-password" aria-label={`MCP ${name}`} value={requiredValues[name] || ""} placeholder={server.envNames?.includes(name) ? "Saved — enter to replace" : "Required by this server"} onChange={event => setRequiredValues(current => ({ ...current, [name]: event.target.value }))} /></label>)}</div>}
        <div className="sp-integration-actions"><button type="button" onClick={() => void saveServer()}>Save server</button><button type="button" onClick={() => {
          setServer(null); setToken(""); setEnv(""); setRequiredValues({});
        }}>{changed ? "Discard edits" : "Cancel"}</button></div>
      </div>}
      <p className="sp-modal-note">Agent → Ask for approval pauses each MCP tool call. Auto approval executes calls within the requested task.</p>
    </> : <>
      <p className="sp-modal-note">{data ? `${ready} of ${data.skills.length} skills ready. ` : "Checking skills… "}
        Open a skill to review its instructions and requirements.</p>
      <div className="sp-integration-actions"><button type="button" aria-expanded={showSkillImport} onClick={() => setShowSkillImport(value => !value)}>{showSkillImport ? "Close import" : "Add a skill"}</button><button type="button" onClick={() => void refresh().catch(error => setError(error.message))}>Recheck requirements</button></div>
      {showSkillImport && <div className="sp-skill-import">
        {(path || content) && <button type="button" onClick={() => { setContent(""); setPath(""); setError(""); }}>Clear import</button>}
      <p className="sp-modal-note">Supports SKILL.md with name and description, also used by Claude. Add a folder with resources or paste instructions. Claude-specific plugins and tools may need adaptation.</p>
      <details className="sp-help-details"><summary>Install from chat with npx skills</summary><p>Ask the agent to install a named skill from a public GitHub repository. It prepares Node.js if needed, downloads the skill, checks requirements and registers it here. Installation follows your approval mode.</p><pre className="sp-skill-preview">npx skills add https://github.com/mattpocock/skills --skill grill-me</pre><p>Skills with scripts or extra requirements stay disabled until you review them. Private repositories and automatic updates are not supported by this importer.</p></details>
      <div className="sp-integration-actions"><button type="button" aria-pressed={mode === "folder"} onClick={() => setMode("folder")}>Local skill folder</button><button type="button" aria-pressed={mode === "paste"} onClick={() => setMode("paste")}>Paste SKILL.md</button></div>
      {mode === "folder" ? <><label className="sp-agent-field"><span>Skill folder</span><input value={path} onChange={event => setPath(event.target.value)} /></label>{data?.canBrowse && <button type="button" onClick={async () => { const result = await action({ action: "browse", path }); if (result?.folder) setPath(result.folder); }}>Browse skill folder</button>}</> : <label className="sp-agent-field"><span>SKILL.md content</span><textarea rows={12} spellCheck={false} value={content} placeholder={'---\nname: my-skill\ndescription: When and how this skill helps.\n---\n\nInstructions…'} onChange={event => setContent(event.target.value)} /></label>}
      <div className="sp-integration-actions"><button type="button" disabled={mode === "folder" ? !path.trim() : !content.trim()} onClick={async () => { const result = await action({ action: "add-skill", ...(mode === "folder" ? { path } : { content }) }); if (result) { setContent(""); setPath(""); setShowSkillImport(false); setNotice("Skill added. Instruction-only skills are enabled; review other skills' requirements before enabling."); } }}>Add skill</button></div>
      </div>}
      {data?.skills.length === 0 && <p className="sp-modal-note">No skills yet. Add one here or ask the agent to install a named skill in chat.</p>}
      {data?.skills.map(skill => {
        const expanded = expandedSkills.includes(skill.id), blocked = !!skill.error || skill.compatibility?.status === "blocked";
        const missing = skill.compatibility?.runtimes.filter(runtime => !runtime.path).map(runtime => runtime.name) || [];
        const reason = skill.error || (missing.length ? `Missing: ${missing.join(", ")}` : blocked ? "Needs adaptation" : skill.enabled ? "Enabled" : skill.compatibility?.status === "review-required" ? "Review before enabling" : "Disabled");
        return <article className="sp-integration-card sp-skill-card" key={skill.id}>
        <header><button type="button" className="sp-skill-toggle" aria-label={`Details for ${skill.name}`} aria-expanded={expanded} aria-controls={`skill-${skill.id}`} onClick={() => setExpandedSkills(current => expanded ? current.filter(id => id !== skill.id) : [...current, skill.id])}><span aria-hidden="true">{expanded ? "⌄" : "›"}</span><span><strong>{skill.name}</strong><small id={`skill-status-${skill.id}`}>{reason}</small></span></button><div className="sp-skill-row-actions"><label><input type="checkbox" aria-label={`Enable ${skill.name}`} aria-describedby={`skill-status-${skill.id}`} checked={skill.enabled} disabled={!skill.enabled && blocked} onChange={event => void toggleSkill(skill, event.target.checked)} /> Enabled</label><button type="button" aria-label={`${skill.canDeleteFiles ? "Delete" : "Remove"} ${skill.name}`} onClick={() => setRemovingSkill(skill.id)}>{skill.canDeleteFiles ? "Delete" : "Remove"}</button></div></header>
        {removingSkill === skill.id && <div className="sp-skill-removal" role="group" aria-label={`Remove ${skill.name}`}><p>{skill.canDeleteFiles ? `Delete ${skill.name} and its downloaded/imported copy from this app?` : `Remove ${skill.name} from the list? Its original folder will be preserved.`}</p><div className="sp-integration-actions"><button type="button" onClick={async () => { if (await action({ action: "remove-skill", id: skill.id, deleteFiles: !!skill.canDeleteFiles })) { setRemovingSkill(null); setExpandedSkills(current => current.filter(id => id !== skill.id)); if (preview?.id === skill.id) setPreview(null); setNotice(skill.canDeleteFiles ? "Skill and its managed files deleted." : "Skill removed. Original files preserved."); } }}>{skill.canDeleteFiles ? "Delete skill and files" : "Remove from list"}</button><button type="button" onClick={() => setRemovingSkill(null)}>Keep skill</button></div></div>}
        {expanded && <div id={`skill-${skill.id}`} className="sp-skill-details">
        <p>{skill.description}</p><small className="sp-integration-path">{skill.path}</small>{skill.error && <p role="alert">{skill.error}</p>}
        {skill.compatibility && <details className="sp-skill-compatibility" open={skill.compatibility.status !== "instructions-only"}><summary>{skill.compatibility.status === "blocked" ? "Needs adaptation / missing runtime" : skill.compatibility.status === "review-required" ? "Review requirements before use" : "Instruction-only skill"}</summary>
          {skill.compatibility.notes.map((note, index) => <p className="sp-modal-note" key={index}>{note}</p>)}
          {!!skill.compatibility.tools.length && <ul>{skill.compatibility.tools.map((tool, index) => <li key={index}>{tool.requested} → {tool.equivalent || "Not supported"}</li>)}</ul>}
          {!!skill.compatibility.runtimes.length && <ul>{skill.compatibility.runtimes.map(runtime => <li key={runtime.name}>{runtime.name}: <code>{runtime.path || "Not found"}</code></li>)}</ul>}
          {!!skill.compatibility.dependencies.length && <details><summary>Dependencies and imports (versions not verified)</summary><pre className="sp-skill-preview">{skill.compatibility.dependencies.join("\n")}</pre></details>}
          {!!skill.compatibility.scripts.length && <details><summary>Scripts ({skill.compatibility.scripts.length})</summary><div className="sp-integration-actions">{skill.compatibility.scripts.map(file => <button type="button" key={file} onClick={() => void showSkill(skill.id, file)}>Read {file}</button>)}</div></details>}
        </details>}
        <div className="sp-integration-actions"><button type="button" disabled={!!skill.error} onClick={() => void showSkill(skill.id)}>Read skill</button></div>
        {preview?.id === skill.id && <details open><summary>{preview.file}</summary><pre className="sp-skill-preview">{preview.content}</pre></details>}
        </div>}
      </article>; })}
      <p className="sp-modal-note">Managed copies are saved in {data?.skillsHome}. Delete removes a managed copy; Remove keeps an external folder intact. Scripts follow Agent approval settings.</p>
    </>}
  </fieldset>;
}
