"use client";
import { useSectionDraft } from "./SettingsDrafts";
import { useReadWhenShown } from "./useReadWhenShown";
import { followRead } from "@/lib/client/settingsDraft";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import { googlePrerequisites, googleProduct, type GoogleProduct } from "@/lib/integrations/googleWorkspaceTypes";
import { GOOGLE_SERVICE_SCOPES, type GoogleAccount, type GoogleGrant, type GoogleService,
  type GoogleWorkspaceSummary } from "@/lib/integrations/googleWorkspaceTypes";
import "./accounts.css";

type AccountsData = GoogleWorkspaceSummary & { bots: AccountBot[] };
type ActionResult = AccountsData & { authorizationUrl?: string; warning?: string; testResults?: { service: GoogleService; connected: boolean; error?: string }[] };
type AccessDraft = { enabledServices: GoogleService[]; grants: GoogleGrant[] };
const initialAccess = (): AccessDraft => ({ enabledServices: ["gmail", "drive", "calendar"], grants: [] });
const pending = (status?: string) => ["pending", "exchanging"].includes(status || "");
const accountAccess = (account: GoogleAccount, bots: AccountBot[]): AccessDraft => ({
  enabledServices: account.enabledServices,
  grants: account.grants.filter(grant => grant.services.length && bots.some(bot => bot.id === grant.botId)) });
type AccessSaved = (previousRevision: string, result: AccountsData) => void;
type Action = (body: Record<string, unknown>, notice?: string) => Promise<ActionResult | null>;

type AccountBot = BotIdentity & { googleTools?: string[] };
const products = [
  { id: "gmail", label: "Gmail", path: "M3 5h18v14H3z M3 6l9 7 9-7",
    note: "Write creates drafts and sends email. Delete moves a single message to Trash." },
  { id: "drive", label: "Drive & Docs", path: "M8 3h8l6 11-4 7H6l-4-7z M8 3l6 11h8 M6 21L16 3 M10 14h4",
    note: "Write creates files and updates Relay uploads. Edit older adds your private files and Docs. Delete moves items to Trash." },
  { id: "calendar", label: "Calendar", path: "M3 5h18v16H3z M3 10h18 M7 3v4 M17 3v4 M7 14h3 M14 14h3 M7 17h3",
    note: "Write creates and edits events. Delete cancels one event you organize. Google may notify guests." },
] as const;
const permissions: Record<GoogleProduct, [GoogleService, string][]> = {
  gmail: [["gmail", "Read"], ["gmailWrite", "Write"], ["gmailDelete", "Delete"]],
  drive: [["drive", "Read"], ["driveWrite", "Write"], ["driveEdit", "Edit older"], ["driveDelete", "Delete"]],
  calendar: [["calendar", "Read"], ["calendarWrite", "Write"], ["calendarDelete", "Delete"]],
};
function allowedByToolset(bot: AccountBot, service: GoogleService) {
  const product = googleProduct(service);
  if (!bot.googleTools) return true;
  return product === service ? bot.googleTools.some(tool => tool.startsWith(product + "_") && !tool.endsWith("_write"))
    : bot.googleTools.includes(product + "_write");
}
function AccessFields({ value, onChange, bots, id }: { value: AccessDraft; onChange: (value: AccessDraft) => void; bots: AccountBot[]; id: string }) {
  const [selected, select] = useState<GoogleProduct>(() => products.find(item => value.enabledServices.includes(item.id))?.id ?? "gmail");
  const product = products.find(item => item.id === selected)!;
  const columns = permissions[selected];
  function toggle(service: GoogleService, enabled: boolean, botId?: string) {
    const remove = (list: GoogleService[]) => list.filter(item => item !== service && !googlePrerequisites(item).includes(service));
    const updated = (list: GoogleService[]) => enabled ? [...list, service] : remove(list);
    if (!botId) {
      const grants = enabled ? value.grants : value.grants.map(grant => ({ ...grant, services: remove(grant.services) }));
      onChange({ enabledServices: updated(value.enabledServices), grants: grants.filter(grant => grant.services.length) });
      return;
    }
    const previous = value.grants.find(grant => grant.botId === botId)?.services || [];
    const services = updated(previous);
    onChange({ ...value, grants: [...value.grants.filter(grant => grant.botId !== botId), ...(services.length ? [{ botId, services }] : [])] });
  }
  function cells(bot?: AccountBot) {
    const services = bot ? value.grants.find(grant => grant.botId === bot.id)?.services ?? [] : value.enabledServices;
    return columns.map(([service, label]) => {
      const missing = googlePrerequisites(service).find(required => !services.includes(required));
      const checked = services.includes(service);
      const reason = bot && !value.enabledServices.includes(service) ? "Enable this permission for the account first"
        : missing ? "Enable " + columns.find(([key]) => key === missing)?.[1] + " first"
        : bot && !allowedByToolset(bot, service) ? "Enable Google accounts in the bot’s Tools & access first" : "";
      const name = product.id === "drive" && service === "driveWrite" ? "Drive write"
        : service === selected ? product.label : product.label + " " + label.toLowerCase();
      return <td key={service}><label className="gw-switch" data-danger={label === "Delete"}>
        <input type="checkbox" id={id + "-" + (bot?.id ?? "account") + "-" + service} aria-label={bot ? bot.name + ": " + name : name}
          aria-description={reason || undefined} checked={checked} disabled={!!reason && !checked}
          onChange={event => toggle(service, event.target.checked, bot?.id)} />
        <span aria-hidden="true" />
      </label></td>;
    });
  }
  return <details className="gw-access" open>
    <summary>Bot access <span>{value.grants.length} selected</span></summary>
    <div className="gw-tabs" role="group" aria-label="Workspace services">{products.map(item => {
      const count = value.grants.filter(grant => grant.services.includes(item.id)).length;
      return <button type="button" key={item.id} aria-pressed={selected === item.id} aria-label={item.label}
        aria-description={count + " bots with access"} onClick={() => select(item.id)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
          <path d={item.path} /></svg>
        {item.label}<span>{count}</span>
      </button>;
    })}</div>
    <div className="gw-info">{product.note}</div>
    <div className="gw-scroll" role="group" aria-label="Google services">
      <table className="gw-grid">
        <caption className="sp-account-sr-only">{product.label} permissions</caption>
        <thead><tr><th scope="col">Access</th>{columns.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}</tr></thead>
        <tbody>
          <tr className="gw-account"><th scope="row">Account</th>{cells()}</tr>
          {bots.map(bot => {
            const limited = columns.some(([key]) => value.enabledServices.includes(key) && !allowedByToolset(bot, key));
            return <tr key={bot.id}>
              <th scope="row"><span aria-hidden="true">{bot.avatar}</span>{bot.name}
                {limited && <small>Enable Google accounts in Tools &amp; access</small>}
              </th>{cells(bot)}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <div className="gw-info gw-caption">Enable the account first, then each bot. Changes require approval unless covered by a task cleanup rule.</div>
  </details>;
}

function AccountCard({ account, bots, busy, signingIn, canConnect, action, connect, revision, accessSaved }: {
  accessSaved: Set<AccessSaved>;
  revision: string; account: GoogleAccount; bots: AccountBot[]; busy: boolean; signingIn: boolean; canConnect: boolean; action: Action;
  connect: (access: AccessDraft, accountId?: string, revision?: string) => Promise<void>;
}) {
  const savedAccess = accountAccess(account, bots), savedKey = JSON.stringify(savedAccess);
  const [access, setAccess] = useState<AccessDraft>(savedAccess);
  const previousSaved = useRef(savedKey), draftRevision = useRef(revision);
  useEffect(() => {
    const previous = previousSaved.current;
    previousSaved.current = savedKey;
    // Token/status refreshes must not discard the user's unsaved selections.
    // A pristine form still follows refreshed persisted account settings.
    setAccess(current => { if (JSON.stringify(current) !== previous) return current;
      draftRevision.current = revision;
      return JSON.parse(savedKey) as AccessDraft;
    });
  }, [savedKey, revision]);
  // A single revision covers all accounts. Notify other drafts synchronously between sequential saves,
  // even when React has not rendered the first response yet. External changes still require a reload.
  useLayoutEffect(() => {
    const advance: AccessSaved = (previousRevision, result) => {
      if (draftRevision.current !== previousRevision) return;
      const next = result.accounts.find(candidate => candidate.id === account.id);
      if (next && JSON.stringify(next) === JSON.stringify(account)) draftRevision.current = result.revision;
    };
    accessSaved.add(advance);
    return () => { accessSaved.delete(advance); };
  }, [accessSaved, account]);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const needsConsent = access.enabledServices.some(service => GOOGLE_SERVICE_SCOPES[service].some(scope => !account.grantedScopes.includes(scope)));
  const changed = JSON.stringify(access) !== savedKey;
  // Reconnect can make the draft match the saved grants. Subsequent edits start at that new revision.
  useLayoutEffect(() => { if (!changed) draftRevision.current = revision; }, [changed, revision]);
  const saveAccess = async () => {
    if (signingIn || needsConsent) return false;
    const result = await action({
      action: "update-access", revision: draftRevision.current, id: account.id, ...access, calendarIds: account.calendarIds
    }, "Account access saved.");
    const saved = result?.accounts.find(item => item.id === account.id);
    if (saved && result) { draftRevision.current = result.revision; setAccess(accountAccess(saved, bots)); }
    return Boolean(saved);
  };
  useSectionDraft("google", "Access for " + account.email, changed, saveAccess);
  return <article className="sp-integration-card sp-account-card" aria-label={`Google account ${account.email}`}>
    <header><div><strong>{account.email}</strong><small>{access.grants.length} of {bots.length} bots with access</small></div>
      <span className={`sp-account-status${account.status === "needs_reauth" ? " needs-attention" : ""}`}>
        {account.status === "connected" ? "Connected" : "Reconnect needed"}</span></header>
    {!savedAccess.grants.length && <p className="sp-account-access-notice" role="status"><strong>No bot can use this account yet.</strong>
      Choose a service and enable Read for a bot, then save access.</p>}
    <fieldset className="sp-account-editor" disabled={busy || signingIn}>
      <AccessFields value={access} onChange={setAccess} bots={bots} id={account.id} />
      {changed && !needsConsent && <p className="gw-info" role="status">Unsaved changes across services. Save access to apply them.</p>}
      {draftRevision.current !== revision && changed && <p className="sp-modal-warn" role="status">Saved access changed. Your selections are preserved. <button type="button" onClick={() => { draftRevision.current = revision; setAccess(savedAccess); }}>Reload saved access (discard these edits)</button></p>}
      {needsConsent && <p className="gw-consent" role="status">Reconnect to allow the additional services selected above.</p>}
      {account.status === "needs_reauth" && <p className="sp-modal-warn">Google access has expired or was revoked. Reconnect this account to continue.</p>}
      <div className="sp-integration-actions">
        <button type="button" className={changed && !needsConsent ? "gw-primary" : ""} disabled={!changed || needsConsent}
          onClick={() => void saveAccess()}>Save access</button>
        <button type="button" className={needsConsent ? "gw-primary" : ""} disabled={!canConnect || !access.enabledServices.length}
          onClick={() => void connect(access, account.id, draftRevision.current)}>Reconnect</button>
        <button type="button" disabled={!canConnect || !account.enabledServices.length || account.status !== "connected"} onClick={() => void action({ action: "test-connection", id: account.id })}>Test connection</button>
      </div>
    </fieldset>
    {confirmDisconnect ? <div className="sp-account-disconnect" role="group" aria-label={`Disconnect ${account.email}`}>
      <p className="sp-modal-note">Disconnect {account.email}? This removes access on this device and requests revocation at Google. Existing chat history is retained.</p>
      <div className="sp-integration-actions"><button type="button" disabled={busy} onClick={() => void action({ action: "disconnect", id: account.id }, "Google account disconnected.")}>Disconnect account</button><button type="button" disabled={busy} onClick={() => setConfirmDisconnect(false)}>Keep connected</button></div>
    </div> : <button type="button" className="sp-account-remove" disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect</button>}
  </article>;
}

function useAccountConnection(active: boolean) {
  const [data, setData] = useState<AccountsData | null>(null);
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  // The client ID as its field shows it, with the saved one a read last found: a read fills a field nobody changed.
  const [client, setClient] = useState({ text: "", saved: "" });
  const setClientId = useCallback((text: string) => setClient(field => ({ ...field, text })), []);
  const [clientSecret, setClientSecret] = useState(""); const [removeSecret, setRemoveSecret] = useState(false);
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const [accessSaved] = useState(() => new Set<AccessSaved>());
  const mounted = useRef(false); const actionController = useRef<AbortController | null>(null); const mutationVersion = useRef(0);
  const signingIn = pending(data?.authorization?.status);
  // A read asked before a change was saved here answers with what was saved before it: it is dropped (mutationVersion).
  const refresh = useCallback(async (signal: AbortSignal, keepMessage = false) => {
    const version = mutationVersion.current;
    const response = await fetch("/api/accounts", { signal, cache: "no-store" });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || "Google account settings could not be loaded.");
    if (signal.aborted || version !== mutationVersion.current) return;
    const saved: string = value.configuration.clientId;
    setData(value); setClient(field => ({ text: followRead(field.text, field.saved, saved), saved }));
    if (!keepMessage) setError("");
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; actionController.current?.abort(); };
  }, []);
  // Read each time the section is shown. It stays mounted behind the others, where main mounted it anew: an account's
  // sign-in can expire in a run, and a bot can be imported, while another section is shown. The read fills what is
  // saved and leaves what the user changed: an access selection (AccountCard), a typed client ID (followRead) and the
  // message of a save. A read that failed is made again on return, so "Reopen this section" means coming back to it.
  const readShown = useCallback((signal: AbortSignal) => refresh(signal, true), [refresh]);
  useReadWhenShown(active, readShown, setError);
  useEffect(() => {
    if (!signingIn) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { await refresh(controller.signal); }
      catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 1200);
    }
    timer = setTimeout(() => void poll(), 1200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [refresh, signingIn]);
  const authorizationId = data?.authorization?.id, authorizationStatus = data?.authorization?.status;
  const hasAuthorization = Boolean(data?.authorization);
  useEffect(() => {
    if (authorizationStatus === "connected") { setAuthorizationUrl(""); setNotice("Google account connected. Review bot access below."); }
    else if (hasAuthorization && !pending(authorizationStatus)) setAuthorizationUrl("");
  }, [authorizationId, authorizationStatus, hasAuthorization]);

  const action: Action = async (body, successNotice) => {
    // The ref also covers clicks and sequential saves that happen before the busy state renders.
    if (actionController.current) return null;
    mutationVersion.current++;
    setBusy(true); setError(""); setNotice("");
    const controller = new AbortController(); actionController.current = controller;
    try {
      const response = await fetch("/api/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(["save-client", "connect", "update-access"].includes(String(body.action)) ? { revision: data?.revision } : {}), ...body }), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409 || response.status === 428) {
          const saved = await fetch("/api/accounts", { signal: controller.signal, cache: "no-store" });
          if (saved.ok && mounted.current && !controller.signal.aborted) setData(await saved.json());
        }
        throw new Error(result.error || "Google account settings could not be updated.");
      }
      if (!mounted.current || controller.signal.aborted) return null;
      mutationVersion.current++;
      if (body.action === "update-access" && typeof body.revision === "string") {
        for (const advance of accessSaved) advance(body.revision, result);
      }
      // A client ID saved here is what its field was filled from: left on the one saved before, the field counted as
      // changed, and a client ID saved elsewhere later was an unsaved change of this section on return.
      if (body.action === "save-client") setClient({ text: result.configuration.clientId, saved: result.configuration.clientId });
      setData(result);
      const checks = (result as ActionResult).testResults?.map(item => {
        const label = products.find(service => service.id === googleProduct(item.service))?.label;
        return label + ": " + (item.connected ? "Connected" : item.error || "Check failed");
      });
      setNotice(result.warning || checks?.join(" · ") || successNotice || "");
      return result;
    } catch (error) { if (mounted.current && !controller.signal.aborted) setError((error as Error).message); return null; }
    finally {
      actionController.current = null;
      if (mounted.current && !controller.signal.aborted) setBusy(false);
    }
  };
  async function connect(selected: AccessDraft, accountId?: string, revision?: string) {
    const result = await action({ action: "connect", ...(revision ? { revision } : {}), services: selected.enabledServices, grants: selected.grants, ...(accountId ? { accountId } : {}) });
    if (result?.authorizationUrl) {
      const url = new URL(result.authorizationUrl);
      if (url.origin !== "https://accounts.google.com") { setError("Google returned an unexpected sign-in address."); return; }
      setAuthorizationUrl(url.href);
    }
  }
  return {
    data, error, notice, busy, clientId: client.text, setClientId, clientSecret, setClientSecret, removeSecret, setRemoveSecret,
    authorizationUrl, signingIn, action, connect, accessSaved
  };
}

export default function AccountsSettings({ active = true }: { active?: boolean }) {
  const {
    data, error, notice, busy, clientId, setClientId, clientSecret, setClientSecret, removeSecret, setRemoveSecret,
    authorizationUrl, signingIn, action, connect, accessSaved
  } = useAccountConnection(active);
  const [access, setAccess] = useState<AccessDraft>(initialAccess);
  const configured = Boolean(data?.configuration.clientId);
  const canConnect = configured && Boolean(data?.configuration.secureStorageAvailable);
  const changedClient = Boolean(data && (data.configuration.clientId !== clientId || clientSecret || removeSecret));
  async function saveClient() {
    if (!clientId.trim() || !data?.configuration.secureStorageAvailable || busy || signingIn || data.accounts.length) return false;
    const saved = await action({
      action: "save-client", clientId: clientId.trim(), ...(clientSecret ? { clientSecret } : {}), removeClientSecret: removeSecret
    }, "Google connection setup saved.");
    if (saved) { setClientSecret(""); setRemoveSecret(false); }
    return Boolean(saved);
  }
  useSectionDraft("google", "Google connection", changedClient, saveClient);
  return <section className="sp-integration-settings sp-account-settings" aria-label="Google Workspace accounts">
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}
    {notice && <p className="sp-modal-note" role="status">{notice}</p>}
    {!data ? <p className="sp-modal-note">{error ? "Reopen this section to try loading your accounts again." : "Loading Google accounts…"}</p> : <>
      {!data.configuration.secureStorageAvailable && <p className="sp-modal-warn">Google sign-in needs secure storage. Open Relay on a desktop with system key storage enabled.</p>}
      <details className="sp-help-details sp-account-setup">
        <summary>{configured ? "Google connection setup" : "Set up your Google connection"}</summary>
        <p>Use an OAuth client from your Google Cloud project. Your Google password stays with Google.</p>
        <ol><li>Enable the Gmail, Google Drive, Google Docs and Google Calendar APIs in the
          {" "}<a href="https://console.cloud.google.com/apis/library" target="_blank" rel="noreferrer">API library</a> for the services you need.</li>
          <li>Configure your <a href="https://console.cloud.google.com/auth/branding" target="_blank" rel="noreferrer">consent screen</a>. If the app is in testing, add your Google account as a test user under Audience.</li>
          <li>Create a <strong>Desktop app</strong> client in <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Google Auth Platform → Clients</a>, then copy its client ID here.</li></ol>
        <p><a href="https://developers.google.com/identity/protocols/oauth2/native-app" target="_blank" rel="noreferrer">Google desktop sign-in guide</a> · <a href="https://developers.google.com/workspace/guides/configure-oauth-consent" target="_blank" rel="noreferrer">Consent setup guide</a></p>
        <fieldset className="sp-agent-fields sp-account-editor" disabled={busy || signingIn || Boolean(data.accounts.length)}>
          <label className="sp-agent-field"><span>Desktop OAuth client ID</span><input value={clientId} maxLength={300} autoComplete="off" spellCheck={false} placeholder="…apps.googleusercontent.com" onChange={event => setClientId(event.target.value)} /></label>
          <label className="sp-agent-field"><span>Client secret (if provided by Google)</span><input type="password" autoComplete="new-password" maxLength={2000} value={clientSecret} placeholder={removeSecret ? "Will be removed on save" : data.configuration.clientSecretConfigured ? "Saved · enter to replace" : "Optional"} onChange={event => { setClientSecret(event.target.value); setRemoveSecret(false); }} /></label>
          {data.configuration.clientSecretConfigured && <label className="sp-agent-field"><span>Remove saved client secret</span><input type="checkbox" checked={removeSecret} onChange={event => { setRemoveSecret(event.target.checked); setClientSecret(""); }} /></label>}
          <button type="button" disabled={!clientId.trim() || !data.configuration.secureStorageAvailable} onClick={() => void saveClient()}>Save Google setup</button>
        </fieldset>
        {Boolean(data.accounts.length) && <p>Disconnect your Google accounts before changing the OAuth client.</p>}
      </details>
      <details className="sp-help-details"><summary>Google data in agent tasks</summary>
        <p>Retrieved content goes to the bot’s model service. Credentials are encrypted on this device. Disconnecting keeps chat history.
          Google conversations skip automatic memory, journal copies and extra review and history-summary models.</p>
        <p>Save existing scheduled tasks again after granting access. For bots with limited tools, enable Google accounts in Tools &amp; access.</p>
      </details>
      {signingIn && <div className="sp-account-authorization" role="status"><strong>{data.authorization?.status === "exchanging" ? "Finishing Google sign-in…" : "Complete sign-in in your browser"}</strong><p className="sp-modal-note">Keep Relay open while you choose your account and approve the selected services.</p><div className="sp-integration-actions">{authorizationUrl && <a href={authorizationUrl} target="_blank" rel="noreferrer">Open Google sign-in</a>}<button type="button" disabled={busy} onClick={() => void action({ action: "cancel-authorization" }, "Google sign-in cancelled.")}>Cancel sign-in</button></div></div>}
      {data.authorization?.status === "error" && <p role="alert" className="sp-modal-warn">{data.authorization.error || "Google sign-in failed. Please try again."}</p>}
      {data.authorization?.status === "expired" && <p className="sp-modal-warn">Google sign-in expired. Start again to connect your account.</p>}
      {data.accounts.map(account => <AccountCard key={account.id} revision={data.revision} account={account} bots={data.bots}
        busy={busy} signingIn={signingIn} canConnect={canConnect} action={action} connect={connect} accessSaved={accessSaved} />)}
      {!data.accounts.length && !signingIn && <div className="sp-account-empty"><strong>No Google account connected</strong><p className="sp-modal-note">{configured ? "Choose services and bot access below, then sign in with Google." : "Save your Google connection setup above to get started."}</p></div>}
      {configured && !data.accounts.length && !signingIn && <fieldset className="sp-account-editor sp-account-connect" disabled={busy || !canConnect}>
        <AccessFields value={access} onChange={setAccess} bots={data.bots} id="new-google" />
        {!access.grants.length && <p className="sp-account-access-notice">No bots selected. You can connect now, but no bot will be able to use this account until you select and save its access.</p>}
        <div className="sp-integration-actions"><button type="button" disabled={!access.enabledServices.length} onClick={() => void connect(access)}>Connect Google Workspace</button></div>
      </fieldset>}
    </>}
  </section>;
}
