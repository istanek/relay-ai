"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

const WIDTH_KEY = "spark-chat.review-width";
const MIN_PANEL = 320, MIN_CHAT = 480, HANDLE = 8;
/** The narrow panel shown while the task panel is closed (app/SessionPanel.tsx) and the chat width it must leave. */
const ASIDE = 288, CHAT_BESIDE_ASIDE = 520;

/** The side panel's width as the user left it, kept on this computer; null forgets it. */
function storeWidth(value: number | null) {
  try {
    if (value === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(value));
  } catch { /* A blocked store must not prevent resizing this window. */ }
}

export default function ResizableReviewLayout({ children, panel, aside, hidden, onSplitChange }: {
  children: ReactNode; panel: ReactNode; aside?: ReactNode; hidden?: boolean; onSplitChange: (possible: boolean) => void;
}) {
  const layout = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; startX: number; startWidth: number; width: number } | null>(null);
  const panelId = useId();
  const [preferred, setPreferred] = useState<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [available, setAvailable] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const stacked = narrow || (available > 0 && available < MIN_PANEL + MIN_CHAT + HANDLE);
  const maximum = Math.max(MIN_PANEL, Math.floor(available) - MIN_CHAT - HANDLE);
  const clamp = (value: number) => Math.max(MIN_PANEL, Math.min(maximum, Math.round(value)));
  const width = clamp(preview ?? preferred ?? Math.min(1000, available * .48));

  const cancelDrag = useCallback(() => {
    const active = drag.current;
    drag.current = null;
    setPreview(null);
    if (active && handle.current?.hasPointerCapture(active.pointer)) handle.current.releasePointerCapture(active.pointer);
  }, []);

  function remember(value: number | null) {
    setPreferred(value);
    storeWidth(value);
  }

  function finish() {
    const active = drag.current;
    if (!active) return;
    if (active.width !== active.startWidth) remember(clamp(active.width));
    cancelDrag();
  }

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= MIN_PANEL) setPreferred(saved);
    } catch { /* Optional UI preference. */ }
    const element = layout.current!;
    const media = window.matchMedia("(max-width: 940px)");
    const measure = () => {
      cancelDrag();
      const measured = element.getBoundingClientRect().width;
      if (measured > 0) {
        setAvailable(measured);
        onSplitChange(!media.matches && measured >= Math.max(ASIDE + CHAT_BESIDE_ASIDE, MIN_PANEL + MIN_CHAT + HANDLE));
      }
      setNarrow(media.matches);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    media.addEventListener("change", measure);
    window.addEventListener("blur", cancelDrag);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", measure);
      window.removeEventListener("blur", cancelDrag);
    };
  }, [cancelDrag, onSplitChange]);

  const open = Boolean(panel);
  // A requested session can also take over a compact workspace.
  const besideChat = !open && Boolean(aside) && !narrow && available >= ASIDE + CHAT_BESIDE_ASIDE;
  useEffect(() => { if (!open || hidden || stacked) cancelDrag(); }, [open, hidden, stacked, cancelDrag]);

  return <div ref={layout} hidden={hidden}
    className={`sp-chat-layout${open ? " sp-chat-reviewing" : ""}${stacked ? " sp-review-stacked" : ""}${preview === null ? "" : " sp-review-resizing"}`}
    style={{ "--sp-review-width": `${width}px` } as CSSProperties}>
    {children}
    {!open && aside && <div className={besideChat ? "sp-session-pane" : "sp-session-pane rs-compact-session"}>{aside}</div>}
    {open && <>
      <div ref={handle} className="sp-review-resizer" role="separator" aria-label="Side panel width"
        aria-orientation="vertical" aria-controls={panelId} aria-valuemin={MIN_PANEL} aria-valuemax={maximum}
        aria-valuenow={width} aria-valuetext={`${width} pixels`} tabIndex={stacked ? -1 : 0}
        onPointerDown={event => {
          if (stacked || event.button !== 0 || drag.current) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, startX: event.clientX, startWidth: width, width };
          setPreview(width);
        }}
        onPointerMove={event => {
          const active = drag.current;
          if (!active || active.pointer !== event.pointerId) return;
          active.width = clamp(active.startWidth + active.startX - event.clientX);
          setPreview(active.width);
        }}
        onPointerUp={event => { if (drag.current?.pointer === event.pointerId) finish(); }}
        onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
        onDoubleClick={() => { cancelDrag(); remember(null); }}
        onKeyDown={event => {
          if (event.key === "Escape" && drag.current) { event.preventDefault(); cancelDrag(); return; }
          if (stacked || drag.current) return;
          const step = event.shiftKey ? 40 : 10;
          const next = event.key === "ArrowLeft" ? width + step : event.key === "ArrowRight" ? width - step
            : event.key === "Home" ? MIN_PANEL : event.key === "End" ? maximum : null;
          if (next === null) return;
          event.preventDefault();
          remember(clamp(next));
        }} />
      <div id={panelId} className="sp-review-pane">{panel}</div>
    </>}
  </div>;
}
