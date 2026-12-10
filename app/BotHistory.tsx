"use client";
import { useEffect, useState } from "react";
import type { BotProfile, BotVersion } from "@/lib/team/botTypes";

/** Who saved a version, as a history row says it. A bot is named by the note kept with its change. */
const WHO: Record<string, (version: BotVersion) => string> = {
  user: () => "You",
  agent: version => version.note ? `${version.note}, a bot` : "A bot",
  import: () => "An import",
};
const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
/** One row in words: who did what. The state a bot was in before its first kept change has no author. */
function said(version: BotVersion) {
  if (version.change === "baseline") return "How this bot was before its first kept change";
  const who = (WHO[version.author] ?? WHO.user)(version);
  if (version.change === "created") return `${who} created this bot`;
  if (version.change === "restored") return `${who} restored the version of ${when(Number(version.note))}`;
  const fields = version.changes.map(change => change.field.toLowerCase()).join(", ");
  return `${who} ${version.change === "imported" ? "imported" : "changed"}${fields ? `: ${fields}` : " it"}`;
}

/**
 * The kept versions of a bot's profile, the newest first, and the way back to one (lib/team/bots.ts botHistory and
 * restoreBotVersion). Read when the tab opens; a restore is a save like any other and closes the editor.
 */
export default function BotHistory({ botId, disabled, onRestored }: {
  botId: string; disabled: boolean; onRestored: (bots: BotProfile[], saved: BotProfile) => void;
}) {
  const [versions, setVersions] = useState<BotVersion[] | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(0);
  useEffect(() => {
    let live = true;
    fetch(`/api/bots?history=${encodeURIComponent(botId)}`).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load the history.");
      if (live) setVersions(data.versions);
    }).catch(caught => { if (live) setError((caught as Error).message); });
    return () => { live = false; };
  }, [botId]);
  const restore = async (version: BotVersion) => {
    setBusy(version.id); setError("");
    try {
      const response = await fetch("/api/bots", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "restore", version: version.id }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not restore this version.");
      onRestored(data.bots, data.bot);
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(0); }
  };
  return <div className="sp-bot-history">
    <p className="sp-modal-note">Every saved change of this bot is kept here, the newest first, with who made it: you, a bot through its
      tools, or an import. Restore brings back that version&apos;s name, instructions, model, teammates and tools. It does not change computer
      access, and it is saved as a new version, so a restore can be taken back too.</p>
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}
    {versions === null && !error && <p className="sp-modal-note" role="status">Loading history…</p>}
    {versions?.length === 0 && <p className="sp-modal-note" role="status">Nothing has been changed since history began. The next saved
      change keeps this version too, so it can be brought back.</p>}
    {versions && versions.length > 0 && <ol aria-label="Versions of this bot">{versions.map(version => <li key={version.id}>
      <div className="sp-bot-history-row">
        <span><strong>{when(version.saved)}</strong> · {said(version)}</span>
        {version.current ? <small>Same as now</small> : <button type="button" disabled={disabled || busy !== 0} onClick={() => void restore(version)}>
          {busy === version.id ? "Restoring…" : "Restore"}</button>}
      </div>
      {version.changes.length > 0 && <details><summary>What changed</summary>
        <dl>{version.changes.map(change => <div key={change.field}><dt>{change.field}</dt><dd><s>{change.from}</s> → {change.to}</dd></div>)}</dl>
      </details>}
    </li>)}</ol>}
  </div>;
}
