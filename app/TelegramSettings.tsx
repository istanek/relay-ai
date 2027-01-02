"use client";

import { useEffect, useState } from "react";

type Status = {
  state: "checking" | "pairing" | "connected" | "disconnected";
  agent?: string;
  expired?: boolean; username?: string; account?: string; persistent: boolean; working: boolean; expires?: number; command?: string; error?: string;
};

async function telegram(agentId: string, operation: "status" | "pair" | "disconnect", token?: string, signal?: AbortSignal): Promise<Status> {
  const response = await fetch("/api/integrations", {
    method: "POST", headers: { "content-type": "application/json" }, signal,
    body: JSON.stringify({ action: "telegram", agentId, operation, token }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not read Telegram settings.");
  return result;
}

export default function TelegramSettings({ active, agentId, name }: { active: boolean; agentId: string; name: string }) {
  const [status, setStatus] = useState<Status>();
  const [readError, setReadError] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!active || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await telegram(agentId, "status", undefined, controller.signal);
        if (controller.signal.aborted) return;
        setReadError("");
        setStatus(old => old?.expires && next.expires === old.expires ? { ...next, command: old.command } : next);
      } catch (error) {
        if (controller.signal.aborted) return;
        setReadError((error as Error).message);
        setStatus(undefined);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, 2500);
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, agentId, busy]);

  async function act(operation: "pair" | "disconnect") {
    setBusy(true); setError(""); setCopied(false); setToken("");
    try { setStatus(await telegram(agentId, operation, operation === "pair" ? token.trim() : undefined)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  const connected = status?.state === "connected", pairing = status?.state === "pairing";
  const canPair = status?.state === "disconnected" && !status.error;
  const command = status?.command;
  return <fieldset className="sp-integration-settings" disabled={busy || !status}>
    <p className="sp-modal-note">Give {name} a private Telegram chat. Each agent needs a separate bot. Pairing changes take effect immediately.</p>
    <section className="sp-integration-card" aria-label="Telegram connection">
      <div role="status"><strong>{busy ? "Updating…" : !status ? "Checking connection…" : connected ? "Connected to @" + status.username
        : pairing ? "Pair with @" + status.username : canPair ? "Not connected" : status.state === "checking" ? "Checking bot…" : "Disconnected"}</strong>
        {connected && <> · Account {status.account} · {status.agent ?? "Agent unavailable"} · {status.working ? "Working" : "Ready"}</>}</div>
      {status && !status.persistent && <p className="sp-modal-warn">Secure storage is unavailable. Pairing lasts until Relay closes.</p>}
      {status?.expired && <p className="sp-modal-warn">Pairing expired. Start again for a fresh code.</p>}
      {canPair && <>
        <p className="sp-modal-note">Create a dedicated bot with /newbot in @BotFather on Telegram. Paste its token here only.</p>
        <label className="sp-agent-field"><span>Bot token</span>
          <input type="password" autoComplete="off" spellCheck={false} value={token}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); if (token.trim()) void act("pair"); } }}
            onChange={event => setToken(event.target.value)} />
        </label>
        <div className="sp-integration-actions">
          <button type="button" disabled={!token.trim()} onClick={() => void act("pair")}>Start pairing</button>
        </div>
      </>}
      {pairing && <><p className="sp-modal-note">{command
        ? "Send this command in a private chat with your bot within five minutes. Anyone with this code can pair. Keep it private."
        : "Pairing is in progress. If you lost the code, cancel and start again."}</p>
        {command && <code className="sp-integration-path">{command}</code>}</>}
      {connected && <p className="sp-modal-note">Use /new for a fresh chat or /model to change the model and thinking level.
        Relay sends images and HTML files created for your requests here. Tap a choice or type your answer when asked.</p>}
      {status && !canPair && <div className="sp-integration-actions">
        {command && <button type="button" onClick={() => void navigator.clipboard.writeText(command)
          .then(() => setCopied(true), () => setError("Select the command and copy it manually."))}>{copied ? "Copied" : "Copy command"}</button>}
        <button type="button" onClick={() => void act("disconnect")}>{pairing ? "Cancel pairing" : "Disconnect"}</button>
      </div>}
      {(error || readError || status?.error) && <p role="alert" className="sp-modal-warn">{error || readError || status?.error}</p>}
    </section>
    <p className="sp-modal-note">Keep Relay running to receive messages. The paired account can use {name}’s tools and workspace.
      You can choose a suggested team in Telegram and follow each agent’s progress.
      Your approval rules still apply. Questions and approval requests for Telegram tasks and their scheduled runs
      also go to this private chat. Each approval applies once.</p>
    {connected && <p className="sp-modal-note">Disconnect removes the saved link and stops replies. Running tasks continue on the desktop.</p>}
  </fieldset>;
}
