"use client";

export type ConditionKind = "" | "folder" | "page";

/**
 * The task editor's field for a condition on each occurrence (lib/team/taskTrigger.ts): the task runs only when a
 * folder of its workspace changed, or when a web page's text did. Offered for a repeating task; a task that runs once
 * has one occurrence to pass over.
 */
export default function TaskCondition({ kind, value, onKind, onValue }: {
  kind: ConditionKind; value: string; onKind: (kind: ConditionKind) => void; onValue: (value: string) => void;
}) {
  return <div className="sp-task-unattended">
    <label>Run
      <select aria-label="Run condition" value={kind} onChange={event => { onKind(event.target.value as ConditionKind); onValue(""); }}>
        <option value="">at every scheduled time</option>
        <option value="folder">only when a folder changed</option>
        <option value="page">only when a web page changed</option>
      </select>
    </label>
    {kind === "folder" && <label>Folder in the workspace<input required maxLength={300} value={value} onChange={event => onValue(event.target.value)}
      placeholder="inbox" /></label>}
    {kind === "page" && <label>Page address<input required type="url" maxLength={2000} value={value} onChange={event => onValue(event.target.value)}
      placeholder="https://example.com/news" /></label>}
    {kind === "folder" && <p className="sp-modal-note">
      At each scheduled time the app looks at the folder&apos;s files: their names, sizes and times of change, never their content. When
      nothing was added, changed or removed since the last look, the run is skipped, with no chat and no model request. When
      something was, the run is told which files. Files that are there when you save start nothing. Run now starts a run either way.
    </p>}
    {kind === "page" && <p className="sp-modal-note">
      At each scheduled time the app reads the page itself, without a model and without a browser, and compares its text with the last
      reading. When the text is the same, the run is skipped, with no chat and no model request. When it changed, the run is told the
      address and reads the page. The first reading starts nothing, a page that cannot be read starts nothing, and a page whose text
      differs on every load starts a run every time. Only public addresses. Run now starts a run without reading the page first.
    </p>}
  </div>;
}
