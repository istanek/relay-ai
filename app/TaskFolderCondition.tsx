"use client";

/**
 * The task editor's field for a condition on each occurrence (lib/team/taskTrigger.ts): the task runs only when a
 * folder of its workspace changed. Offered for a repeating task; a task that runs once has one occurrence to pass over.
 */
export default function TaskFolderCondition({ watching, folder, onWatching, onFolder }: {
  watching: boolean; folder: string; onWatching: (watching: boolean) => void; onFolder: (folder: string) => void;
}) {
  return <div className="sp-task-unattended">
    <label className="sp-bot-check">
      <input type="checkbox" checked={watching} onChange={event => onWatching(event.target.checked)} />
      Run only when a folder changed
    </label>
    {watching && <label>Folder in the workspace<input required maxLength={300} value={folder} onChange={event => onFolder(event.target.value)}
      placeholder="inbox" /></label>}
    <p className="sp-modal-note">
      At each scheduled time the app looks at the folder&apos;s files: their names, sizes and times of change, never their content. When
      nothing was added, changed or removed since the last look, the run is skipped, with no chat and no model request. When
      something was, the run is told which files. Files that are there when you save start nothing. Run now starts a run either way.
    </p>
  </div>;
}
