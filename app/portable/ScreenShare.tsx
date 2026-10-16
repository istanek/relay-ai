"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { portableJson } from "./portableTypes";
import { waitForScreenFrame } from "./screenFrames";

type Source = { id: string; name: string };
export type ScreenShareHandle = { stop(): Promise<void> };
const request = <T,>(body: object) => portableJson<T>("/api/portable/screen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function frame(video: HTMLVideoElement) {
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2) throw new Error("The selected window is not supplying an image. Restore it or choose another window.");
  const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas"); canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare the screen image.");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

export default forwardRef<ScreenShareHandle, {
  disabled: boolean; snapshotDisabled: boolean; ensureConversation(): Promise<string>; onSnapshot(file: File): Promise<void>; onError(message: string): void;
}>(function ScreenShare({ disabled, snapshotDisabled, ensureConversation, onSnapshot, onError }, ref) {
  const [picker, setPicker] = useState<"snapshot" | "live" | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [pending, setPending] = useState(false);
  const [sharing, setSharing] = useState("");
  const [preview, setPreview] = useState("");
  const [filter, setFilter] = useState("");
  const session = useRef<{ stream: MediaStream; video: HTMLVideoElement; controller: AbortController; id?: string; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const revision = useRef(0);
  const mounted = useRef(true);
  const stop = useCallback(async () => {
    revision.current++;
    const previous = session.current; session.current = null;
    if (previous) { previous.controller.abort(); clearTimeout(previous.timer); previous.stream.getTracks().forEach(track => track.stop()); previous.video.srcObject = null; }
    if (mounted.current) { setSharing(""); setPreview(""); setPicker(null); setPending(false); }
    await request({ action: "stop", ...(previous?.id ? { id: previous.id } : {}) }).catch(() => {});
  }, []);
  useImperativeHandle(ref, () => ({ stop }), [stop]);
  useEffect(() => {
    mounted.current = true;
    const ended = () => { void stop(); };
    window.addEventListener("fixer-screen-stop", ended);
    window.addEventListener("pagehide", ended);
    return () => { mounted.current = false; window.removeEventListener("fixer-screen-stop", ended); window.removeEventListener("pagehide", ended); void stop(); };
  }, [stop]);

  const open = async (mode: "snapshot" | "live") => {
    if (disabled || pending) return;
    const opening = revision.current + 1;
    await stop();
    if (!mounted.current || revision.current !== opening) return;
    const ticket = revision.current;
    onError("");
    setPicker(mode); setPending(true); setSources([]); setFilter("");
    try {
      const data = await request<{ sources: Source[] }>({ action: "sources" });
      if (mounted.current && revision.current === ticket) setSources(data.sources);
    } catch (error) { if (mounted.current && revision.current === ticket) { setPicker(null); onError(error instanceof Error ? error.message : "Could not list windows."); } }
    finally { if (mounted.current && revision.current === ticket) setPending(false); }
  };

  const choose = async (source: Source) => {
    if (!picker || pending) return;
    const mode = picker, ticket = revision.current;
    const fresh = () => mounted.current && revision.current === ticket;
    setPending(true);
    try {
      await request({ action: "select", sourceId: source.id });
      if (!fresh()) return;
      const media = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: false });
      if (!fresh()) { media.getTracks().forEach(track => track.stop()); return; }
      const video = document.createElement("video"); video.muted = true; video.srcObject = media;
      const active: NonNullable<typeof session.current> = { stream: media, video, controller: new AbortController() };
      session.current = active;
      // A source can disappear or be minimized before the first frame arrives.
      await waitForScreenFrame(video, media, active.controller.signal);
      if (!fresh()) return;
      const image = frame(video);
      if (mode === "snapshot") {
        // Stop capture before uploading: the attached image remains local until Send.
        await stop();
        if (!mounted.current || revision.current !== ticket + 1) return;
        const bytes = Uint8Array.from(atob(image.split(",")[1]), char => char.charCodeAt(0));
        await onSnapshot(new File([bytes], `screen-${Date.now()}.jpg`, { type: "image/jpeg" }));
        return;
      }
      const conversationId = await ensureConversation();
      if (!fresh()) return;
      const started = await request<{ id: string }>({ action: "start", conversationId, source: source.name });
      if (!fresh()) { await request({ action: "stop", id: started.id }); return; }
      active.id = started.id;
      media.getVideoTracks().forEach(track => track.addEventListener("ended", () => { if (session.current === active) void stop(); }, { once: true }));
      const refresh = async () => {
        if (!fresh() || session.current !== active) return;
        try {
          await waitForScreenFrame(video, media, active.controller.signal, 5000);
          if (!fresh()) return;
          const data = frame(video);
          await request({ action: "frame", id: active.id, conversationId, data });
          if (fresh()) { setSharing(source.name); setPicker(null); setPreview(data); active.timer = setTimeout(() => void refresh(), 3000); }
        } catch (error) { if (fresh()) { await stop(); onError(error instanceof Error ? error.message : "Screen sharing ended."); } }
      };
      await refresh();
    } catch (error) { if (fresh()) { await stop(); onError(error instanceof Error ? error.message : "Screen sharing was cancelled."); } }
    finally { if (fresh()) setPending(false); }
  };

  return <>
    <div className="pf-screen-actions">
      {!sharing && <><button type="button" disabled={disabled || snapshotDisabled || pending} onClick={() => void open("snapshot")}>Screenshot</button><button type="button" disabled={disabled || pending} onClick={() => void open("live")}>Share screen</button></>}
      {sharing && <div className="pf-screen-live" role="status"><span className="pf-access-dot" /><span>Sharing: {sharing}<small>Updates every 3 seconds. Fixer can inspect it while working.</small></span><button type="button" onClick={() => void stop()}>Stop sharing</button></div>}
      {preview && <img className="pf-screen-preview" src={preview} alt="Current shared screen preview" />}
    </div>
    {picker && <div className="pf-screen-overlay"><section className="pf-screen-picker" role="dialog" aria-modal="true" aria-label={picker === "snapshot" ? "Take a screenshot" : "Share a window or monitor"} onKeyDown={event => {
      if (event.key === "Escape") void stop();
      if (event.key === "Tab") {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input"));
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <header><h2>{picker === "snapshot" ? "Take a screenshot" : "Share a window or monitor"}</h2><button type="button" className="pf-icon-button" aria-label="Cancel screen selection" onClick={() => void stop()}>×</button></header>
      <p className="pf-note">{picker === "snapshot" ? "Preview the image before sending it." : "Fixer receives still images when it checks your screen. It does not control your mouse or keyboard."} Images sent to your model provider remain in chat history. Use a model that supports images.</p>
      <input autoFocus aria-label="Find a window" placeholder="Find a window or monitor…" value={filter} onChange={event => setFilter(event.target.value)} />
      <div className="pf-screen-sources">{pending ? <p role="status">Preparing screen sharing…</p> : sources.filter(source => source.name.toLowerCase().includes(filter.toLowerCase())).map(source => <button key={source.id} type="button" onClick={() => void choose(source)}><span>{source.id.startsWith("screen:") ? "Monitor" : "Window"}</span>{source.name}</button>)}{!pending && !sources.length && <p>No windows are available. Restore the window and try again.</p>}</div>
    </section></div>}
  </>;
});
