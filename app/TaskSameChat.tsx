"use client";

/**
 * The task editor's switch for a task that keeps to one chat (taskChat in lib/team/scheduledTasks.ts). Offered for a
 * repeating task: one that runs once has a chat to return to only when a bot scheduled it from one. It stands above
 * the switch for the last report, which such a task does not need, and its note points to the switch for commands.
 */
export default function TaskSameChat({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return <div className="sp-task-unattended">
    <label className="sp-bot-check">
      <input type="checkbox" checked={on} onChange={event => onChange(event.target.checked)} />
      Continue in one chat
    </label>
    <p className="sp-modal-note">
      Off: every run opens a chat of its own and starts from the instructions alone. On: every run works in the
      task&apos;s one chat, with its earlier runs and their answers before it, so the task can go on with a goal over
      days. Each run is still a task of its own, with its own limits.
    </p>
    {on && <p role="note" className="sp-modal-note">
      A run then has the whole chat before it. If an earlier run there read a web page, search results or an MCP
      result, this run counts as having read them too: its commands and installations wait for your approval, unless
      the switch below lets them run. It is not told the last report as well: that answer is above it in the chat.
    </p>}
  </div>;
}
