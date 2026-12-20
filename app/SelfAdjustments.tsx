"use client";
import { useState } from "react";
import { adjustmentEvidence, adjustmentTitle, appliesNow, type SelfAdjustment } from "@/lib/storage/selfAdjustments";

const day = (ms: number | undefined) => ms === undefined ? "" : new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const runs = (count: number) => `${count} run${count === 1 ? "" : "s"}`;

/** Where a change stands, in the words of the list. */
function standing(item: SelfAdjustment, enabled: boolean): string {
  if (appliesNow(item) && !enabled) return "Not applied while this is off";
  if (item.state === "active") return item.since?.runs ? `Applies · ${runs(item.since.runs)} since, ${item.since.bad} ended badly` : "Applies · no run since";
  if (item.state === "kept") return `Kept · no harm in ${runs(item.since?.runs ?? 0)} since`;
  if (item.state === "undone") return `Taken back by you · ${day(item.ended)}`;
  if (item.state === "ended") return `Ended · you chose another level · ${day(item.ended)}`;
  return `Taken back by Relay · ${day(item.ended)}${item.reason ? ` · ${item.reason}` : ""}`;
}

/**
 * The changes Relay made by itself from the experience book (lib/review/selfAdjust.ts), newest first, in Settings >
 * Backup & restore. A change that applies has Undo; one that no longer does has Forget, which removes the record and lets
 * Relay decide about that model again. The user's own setting is never rewritten, so there is nothing else to restore.
 */
export default function SelfAdjustments({ adjustments, onChanged }: { adjustments: { enabled: boolean; items: SelfAdjustment[] } | undefined;
  onChanged: () => void }) {
  const [busy, setBusy] = useState(""), [failed, setFailed] = useState("");
  if (!adjustments) return null;
  const act = async (id: string, action: "undo" | "forget") => {
    setBusy(id); setFailed("");
    try {
      // With the other controls over what the app does by itself, Pause and Stop everything: the tasks route.
      const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action: `adjustment_${action}` }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({})) as { error?: string }).error || "The change could not be saved.");
      onChanged();
    } catch (error) { setFailed(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(""); }
  };
  return <>
    <p className="sp-modal-note">{adjustments.enabled
      ? <>When a model keeps spending whole responses on thinking, Relay lowers its thinking one step for new runs and tells you. Your own setting is
        not rewritten: Undo, or choosing a level yourself, brings it back, and Relay takes the change back itself when the runs after it end worse.
        The switch is in Settings &gt; Agent &gt; Advanced settings.</>
      : <>Off in Settings &gt; Agent &gt; Advanced settings. Relay changes nothing by itself, and nothing listed here applies while it is off.</>}</p>
    {adjustments.items.length === 0 ? <p className="sp-modal-note">No change so far.</p>
      : <table className="sp-diagnostics-adjustments" aria-label="Changes Relay made by itself"><thead><tr><th>Change</th><th>Why</th><th>Made</th>
        <th>Where it stands</th><th></th></tr></thead><tbody>
        {adjustments.items.map(item => <tr key={item.id}>
          <td>{adjustmentTitle(item)}<small> · {item.endpoint}</small></td><td>{sentence(adjustmentEvidence(item))}</td><td>{day(item.made)}</td>
          <td>{standing(item, adjustments.enabled)}</td>
          <td><button type="button" disabled={busy === item.id} onClick={() => void act(item.id, appliesNow(item) ? "undo" : "forget")}>
            {appliesNow(item) ? "Undo" : "Forget"}</button></td>
        </tr>)}
      </tbody></table>}
    {failed && <p className="sp-modal-note" role="alert">{failed}</p>}
  </>;
}
