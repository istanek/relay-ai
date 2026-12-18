"use client";
import type { ArchivedMemory } from "@/lib/memory/agentMemory";

const WHY: Record<ArchivedMemory["reason"], string> = {
  duplicate: "It said the same as a note that was kept",
  unused: "No run was given it for 60 days, and this memory was filling up",
  contradicted: "What a later run found contradicted it",
  merged: "It said nearly the same as another note, and one note made of their sentences stands for both",
};

/**
 * The notes Relay's daily upkeep set aside for this bot (lib/memory/memoryUpkeep.ts), in Settings > Identity & memory
 * under the bot's notes. Nothing the upkeep does is a deletion: Restore puts a note back as it was, and Delete is the
 * user's own decision to remove it for good.
 */
export default function MemoryArchive({ items, busy, onAct }: { items: ArchivedMemory[] | undefined; busy: boolean;
  onAct: (body: { action: "restore-note" | "discard-note"; id: string }) => void }) {
  if (!items?.length) return null;
  return <>
    <h3>Set aside by Relay</h3>
    <p className="sp-modal-note">Once a day Relay sets aside notes the agent wrote that repeat another note, or that no run was given for 60 days
      once a memory holds 70 notes; and after a run, a note of the agent&apos;s that the run&apos;s own evidence contradicted. It never moves a
      note you wrote or one shared with the project, and it deletes nothing: Restore puts a note back as it was. The daily upkeep follows
      Settings &gt; Agent &gt; Advanced settings &gt; Let Relay adjust itself from experience. Where you turned on merging there, two of the
      agent&apos;s notes that its model found to say the same are here too, and one note made of their own sentences replaced them: to take a
      merge back, restore both and forget the note that replaced them.</p>
    <div className="sp-memory-list">{items.map(item => <article key={item.id}>
      <header><strong>{item.key}</strong>
        <small>{item.scope === "global" ? "All chats" : "This workspace"} · set aside {new Date(item.archived).toLocaleDateString()}</small></header>
      <p>{item.value}</p>
      <footer><span className="sp-memory-source">{WHY[item.reason] ?? item.reason}</span><span className="sp-memory-actions">
        <button type="button" disabled={busy} onClick={() => onAct({ action: "restore-note", id: item.id })}>Restore</button>
        <button type="button" disabled={busy} onClick={() => onAct({ action: "discard-note", id: item.id })}>Delete</button>
      </span></footer>
    </article>)}</div>
  </>;
}
