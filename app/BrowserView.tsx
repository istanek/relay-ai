"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { BrowserViewStatus } from "@/lib/integrations/browserTypes";
import { ICONS } from "@/lib/client/icons";
import type { BrowserViewTarget } from "@/lib/types";
import styles from "./BrowserView.module.css";

/**
 * The live view of a run's built-in browser session in the review panel (docs/BROWSER.md, "Live view"). View only:
 * the address bar is read-only and nothing here acts on the page; "End browser session" closes it. The line polls
 * every second and the frame every 400 ms, both only while this panel is mounted and visible, and main keeps frames
 * only while a viewer polls. A frame is an object URL in this page's memory, released when the next one replaces it:
 * nothing is saved, and none of it reaches the model.
 */
const STATUS_MS = 1000, FRAME_MS = 400;
const SCOPES = { workspace: "Workspace file", loopback: "Localhost", external: "External site" } as const;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function activityLine(status: BrowserViewStatus | null): string {
  if (!status) return "Connecting to the browser…";
  if (!status.active) return status.activity || "The browser session has ended.";
  if (status.status === "loading" || status.status === "acting") return `${status.activity || (status.status === "loading" ? "Loading the page" : "Working on the page")}…`;
  return status.activity || "Waiting for the agent";
}

export default function BrowserView({ target, onClose, embedded }: { embedded?: boolean; target: BrowserViewTarget; onClose: () => void }) {
  const [status, setStatus] = useState<BrowserViewStatus | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const [ending, setEnding] = useState(false);
  const [errorsOpen, setErrorsOpen] = useState(false);
  // No focus on mount: the view opens by itself during a run, often while the user types the next message (as a draft does).
  const panel = useRef<HTMLElement>(null), shown = useRef<string | null>(null), seq = useRef(0);
  // The last page the session showed: an ended view keeps naming the page its last frame shows.
  const lastPage = useRef({ title: "", page: "" });
  const errorList = useId();
  // The run's own session only: a later run's page never shows under this run's view.
  const query = `conversationId=${encodeURIComponent(target.conversationId)}&runId=${encodeURIComponent(target.runId)}`;
  const live = status?.active !== false;
  // The run ended and took its session's state along: nothing can come back under this view, so it stops asking.
  const over = status !== null && !status.active && !status.runId;
  // In front and laid out: not in a background window, nor inside the hidden chat layout behind settings or tasks.
  const visible = useCallback(() => {
    const node = panel.current;
    return document.visibilityState === "visible" && Boolean(node && (typeof node.checkVisibility === "function" ? node.checkVisibility() : node.offsetParent));
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`/api/browser?${query}`, { cache: "no-store", signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The browser view is not available.");
    if (signal?.aborted) return;
    if (data.active && data.page) lastPage.current = { title: data.title, page: data.page };
    // An unchanged line keeps its object, so a poll that finds nothing new renders nothing.
    setStatus(current => (JSON.stringify(current) === JSON.stringify(data) ? current : data));
    setProblem("");
  }, [query]);

  useEffect(() => {
    if (over) return;
    const controller = new AbortController();
    let busy = false;
    const poll = async () => {
      if (busy || !visible()) return;
      busy = true;
      try { await refresh(controller.signal); }
      catch (error) { if (!controller.signal.aborted) setProblem((error as Error).message || "Could not reach the browser view."); }
      finally { busy = false; }
    };
    void poll();
    const timer = setInterval(() => void poll(), STATUS_MS);
    const onVisible = () => void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [refresh, visible, over]);

  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    let busy = false;
    const pull = async () => {
      if (busy || !visible()) return;
      busy = true;
      try {
        const response = await fetch(`/api/browser/frame?${query}&after=${seq.current}`, { cache: "no-store", signal: controller.signal });
        if (response.status !== 200) return;
        const number = Number(response.headers.get("x-spark-frame-seq")), url = URL.createObjectURL(await response.blob());
        // Decoded before it replaces the frame on screen, so the view never flashes empty.
        const image = new Image();
        image.src = url;
        try { await image.decode(); } catch { URL.revokeObjectURL(url); return; }
        if (controller.signal.aborted) { URL.revokeObjectURL(url); return; }
        if (Number.isSafeInteger(number)) seq.current = number;
        if (shown.current) URL.revokeObjectURL(shown.current);
        shown.current = url;
        setFrame(url);
      } catch { /* The next poll tries again; the line says when the session is gone. */ }
      finally { busy = false; }
    };
    void pull();
    const timer = setInterval(() => void pull(), FRAME_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [live, query, visible]);
  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current); }, []);

  const end = async () => {
    setEnding(true); setProblem("");
    try {
      const response = await fetch("/api/browser", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId: target.conversationId, runId: target.runId, action: "close" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not end the browser session.");
      await refresh();
    } catch (error) { setProblem((error as Error).message); }
    finally { setEnding(false); }
  };

  const lastFrame = !live || Boolean(problem);
  const shownPage = status?.active ? status : frame ? lastPage.current : null;
  const title = shownPage?.title || shownPage?.page || "Agent browser", scope = status?.active ? status.scope : null, errors = status?.errorCount ?? 0;
  return <aside ref={panel} className="sp-code-review" aria-label="Agent browser" onKeyDown={event => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); }
  }}>
    <header className="sp-review-header"><div><span>Agent browser · {live ? "View only" : "Session ended"}</span><h2>{title}</h2></div>
      {!embedded && <button type="button" onClick={onClose} aria-label="Close the browser view">&times;</button>}
    </header>
    <div className={styles.bar}>
      {scope && <span className={styles.scope} data-scope={scope}>{SCOPES[scope]}</span>}
      <input className={styles.address} readOnly value={shownPage?.page ?? ""} placeholder={live ? "No page yet" : "No page"} aria-label="Page address" spellCheck={false} />
    </div>
    <p className={styles.activity} data-status={status?.status ?? "loading"} aria-live="polite"><span className={styles.dot} aria-hidden="true" />
      <span>{lastFrame && frame ? "Last frame · " : ""}{problem ? "Updates paused" : activityLine(status)}</span></p>
    <div className={styles.screen} data-ended={lastFrame ? "" : undefined}>
      {frame ? <img src={frame} alt={`${lastFrame ? "Last frame" : "Live view"} of ${title}`} draggable={false} />
        : <p className={styles.placeholder}>{live ? "Waiting for the first picture of the page…" : "No picture of the page."}</p>}
    </div>
    {problem && <p className="sp-review-notice" role="alert">{problem}</p>}
    {errorsOpen && errors > 0 && <ul id={errorList} className={styles.errors} aria-label="Console errors">{status!.errors.map((line, index) => <li key={index}>{line}</li>)}</ul>}
    <footer className={styles.footer}>
      {status?.active && (errors > 0
        ? <button type="button" className={styles.badge} data-tone="danger" aria-expanded={errorsOpen} aria-controls={errorList} onClick={() => setErrorsOpen(open => !open)}>{plural(errors, "console error")}</button>
        : <span className={styles.badge}>No console errors</span>)}
      {status?.active && status.failedCount > 0 && <span className={styles.badge} data-tone="warning">{plural(status.failedCount, "failed request")}</span>}
      <span className={styles.actions}><span className={styles.note}>{live ? "Closing the view keeps the session open" : "Frames are not saved"}</span>
        <button type="button" className={styles.end} onClick={() => void end()} disabled={!status?.active || ending}>{ending ? "Ending…" : "End browser session"}</button></span>
    </footer>
  </aside>;
}

/**
 * "Agent browser" in the top bar while the shown run has browsed and its view is not in the panel: × only closes the
 * panel, and the run's later pages do not bring it back by themselves, so this is how the user asks for it again.
 */
export function BrowserViewButton({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className={styles.reopen} onClick={onOpen}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.globe} /></svg>Agent browser
  </button>;
}
