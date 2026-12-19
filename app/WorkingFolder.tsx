"use client";
import { useCallback, useEffect, useState } from "react";
import { useDialogFocus } from "./useDialogFocus";

/** Where the agent writes and runs things. */
export type Workspace = { root: string; files: number; canBrowse: boolean };

/**
 * The folder new chats work in, as the page knows it, with the state of the dialog that changes it. A change that
 * fails opens the dialog, which is where its reason is shown: the folder menu under the message box has no place for it.
 */
export type WorkingFolder = {
  workspace: Workspace | null; draft: string; error: string | null; open: boolean;
  setDraft: (value: string) => void; setOpen: (open: boolean) => void;
  save: (options: { browse?: boolean; folder?: string }) => Promise<void>;
};

export function useWorkingFolder(): WorkingFolder {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    () =>
      fetch("/api/workspace")
        .then((response) => response.json())
        .then((data: Workspace) => {
          setWorkspace(data);
          setDraft(data.root);
          return data;
        })
        .catch(() => null),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = useCallback(
    async (options: { browse?: boolean; folder?: string }) => {
      setError(null);
      try {
        const response = await fetch("/api/workspace", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(options),
        });
        const data = await response.json();
        if (!response.ok) {
          setError(data.error ?? `Failed with status ${response.status}.`);
          setOpen(true);
          return;
        }
        setWorkspace(data);
        setDraft(data.root);
        if (!data.cancelled) setOpen(false);
      } catch (caught) {
        setError((caught as Error).message);
        setOpen(true);
      }
    },
    [],
  );

  return { workspace, draft, error, open, setDraft, setOpen, save };
}

/** Focus goes into the dialog, stays there, Escape closes it and focus returns where it was (app/useDialogFocus.ts). */
export function WorkingFolderDialog({ folder }: { folder: WorkingFolder }) {
  const { workspace, draft, error, open, setDraft, setOpen, save } = folder;
  const dialog = useDialogFocus(open, () => setOpen(false));
  if (!open) return null;
  return (
    <div ref={dialog} tabIndex={-1} className="sp-modal" role="dialog" aria-modal="true" aria-label="Working folder">
      <div className="sp-modal-card">
        <header>
          <h2>Working folder</h2>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close">
            &times;
          </button>
        </header>

        <p className="sp-modal-note">
          File tools use this folder. Commands start here with your account permissions.
          Existing runs keep their original folder.
        </p>

        {/* Worth saying plainly: picking a real project here means the
            agent can overwrite it. */}
        <p className="sp-modal-warn">
          Whatever you choose becomes writable. A command it runs starts here but is not
          otherwise fenced in, so point it at a folder you would not mind it changing.
        </p>

        {error && <p className="sp-modal-warn">{error}</p>}

        <label className="sp-folder-field">
          <span>Folder</span>
          <input
            data-autofocus
            value={draft}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) void save({ folder: draft });
            }}
          />
        </label>

        <footer>
          <span>
            {workspace
              ? `${workspace.files} file${workspace.files === 1 ? "" : "s"} in there now`
              : ""}
          </span>
          <span className="sp-folder-actions">
            {workspace?.canBrowse && (
              <button type="button" onClick={() => void save({ browse: true })}>
                Browse…
              </button>
            )}
            <button type="button" onClick={() => void save({ folder: draft })}>
              Use this folder
            </button>
          </span>
        </footer>
      </div>
    </div>
  );
}
