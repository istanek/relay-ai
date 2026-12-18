"use client";

/** A command the user allowed a task, and the files it stays bound to (the tasks route, lib/team/scheduledTasks.ts). */
export type AllowedCommand = { id: string; command: string; created: number; files: string[] };

/**
 * Under a task in Tasks: the commands the user allowed it to run without waiting after outside content
 * (lib/tools/untrustedContent.ts). A command gets here only by "Approve and allow for this task" on an approval card;
 * here it is removed, and the hold on them is lifted. Shown only for a task that has one. It is under the task and
 * not in its editor, because the editor is closed while the task runs and that is when a command may need removing.
 */
export default function TaskAllowedCommands({ commands, hold, busy, onForget, onRelease }: {
  commands: AllowedCommand[]; hold: { path: string; at: number } | null; busy: boolean;
  onForget: (id: string) => void; onRelease: () => void;
}) {
  if (!commands.length) return null;
  return <details className="sp-task-commands">
    <summary>Allowed commands ({commands.length}){hold && " · on hold"}</summary>
    <p className="sp-modal-note">Runs of this task run these exact commands without waiting for you after they read outside content.
      Each waits again when a file it names changes. Commands that always ask still ask.</p>
    {hold && <p role="note" className="sp-modal-warn">
      On hold since {new Date(hold.at).toLocaleString()}: a run of this task that had read outside content wrote {hold.path}. Until you lift
      the hold, these commands wait for you again. Look at that file first.{" "}
      <button type="button" disabled={busy} onClick={onRelease}>Lift the hold</button>
    </p>}
    <ul>{commands.map(item => <li key={item.id}>
      <code>{item.command}</code>
      <small>Allowed {new Date(item.created).toLocaleString()}{item.files.length > 0 && ` · bound to ${item.files.join(", ")}`}</small>
      <button type="button" disabled={busy} aria-label={`Remove the allowed command ${item.command}`} onClick={() => onForget(item.id)}>Remove</button>
    </li>)}</ul>
  </details>;
}
