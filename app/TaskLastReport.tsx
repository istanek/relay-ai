"use client";

/**
 * The task editor's switch for telling each run what the task's last run reported (lib/team/lastReport.ts). Offered
 * for a repeating task: one that runs once has no earlier run. It stands above the switch for commands, which its note
 * points to: a report that came from a run that had read the web holds this run's commands as the web itself would.
 */
export default function TaskLastReport({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return <div className="sp-task-unattended">
    <label className="sp-bot-check">
      <input type="checkbox" checked={on} onChange={event => onChange(event.target.checked)} />
      Tell each run what the last one reported
    </label>
    <p className="sp-modal-note">
      Off: every run starts from the instructions alone, so a daily summary can repeat itself. On: a run is given the
      beginning of the last answer this task delivered and is asked to report what is new.
    </p>
    {on && <p role="note" className="sp-modal-note">
      If that earlier run had read a web page, search results or an MCP result, this run counts as having read them too:
      its commands and installations wait for your approval, unless the switch below lets them run. An answer from a
      chat that holds Gmail, Drive or Calendar content is never passed on.
    </p>}
  </div>;
}
