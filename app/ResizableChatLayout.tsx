"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SIDEBAR_WIDTH } from "@/lib/storage/uiPreferenceTypes";
import { useUiPreferences } from "./UiPreferences";

export default function ResizableChatLayout({ children }: { children: ReactNode }) {
  const { preferences, saving, update } = useUiPreferences();
  const shell = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; startX: number; startWidth: number; width: number } | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const [maximum, setMaximum] = useState<number>(SIDEBAR_WIDTH.max);
  const width = preview ?? preferences.sidebarWidth;
  const visibleWidth = Math.max(SIDEBAR_WIDTH.min, Math.min(width, maximum));
  const clamp = (value: number) => Math.max(SIDEBAR_WIDTH.min, Math.min(maximum, Math.round(value)));

  function finish(save: boolean) {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    setPreview(null);
    if (handle.current?.hasPointerCapture(active.pointer)) handle.current.releasePointerCapture(active.pointer);
    if (save && active.width !== active.startWidth) void update({ sidebarWidth: active.width });
  }

  useEffect(() => {
    const element = shell.current!;
    const observer = new ResizeObserver(([entry]) => {
      setMaximum(Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, Math.floor(entry.contentRect.width / 3))));
    });
    observer.observe(element);
    const cancel = () => {
      const active = drag.current;
      drag.current = null;
      setPreview(null);
      if (active && handle.current?.hasPointerCapture(active.pointer)) handle.current.releasePointerCapture(active.pointer);
    };
    window.addEventListener("blur", cancel);
    return () => { observer.disconnect(); window.removeEventListener("blur", cancel); };
  }, []);

  return <div ref={shell} className={`sp-shell${preview === null ? "" : " sp-sidebar-dragging"}${navigationOpen ? " sp-navigation-open" : ""}`} style={{ "--sp-sidebar-width": `${visibleWidth}px` } as CSSProperties}
    onKeyDown={event => { if (event.key === "Escape" && navigationOpen) { setNavigationOpen(false); navigationToggle.current?.focus(); } }}
    onClick={event => { if ((event.target as HTMLElement).closest(".sp-sidebar button")) setNavigationOpen(false); }}>
    <button type="button" ref={navigationToggle} className="sp-mobile-navigation" aria-label={navigationOpen ? "Close navigation" : "Open navigation"} aria-expanded={navigationOpen} aria-controls="conversation-sidebar" onClick={() => setNavigationOpen(value => !value)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={navigationOpen ? "m6 6 12 12M18 6 6 18" : "M4 6h16M4 12h16M4 18h16"} /></svg></button>
    {navigationOpen && <button type="button" className="sp-navigation-backdrop" aria-label="Dismiss navigation" onClick={() => { setNavigationOpen(false); navigationToggle.current?.focus(); }} />}
    {children}
    <div
      ref={handle}
      className="sp-sidebar-resizer"
      role="separator"
      aria-label="Conversation sidebar width"
      aria-orientation="vertical"
      aria-controls="conversation-sidebar"
      aria-valuemin={SIDEBAR_WIDTH.min}
      aria-valuemax={maximum}
      aria-valuenow={visibleWidth}
      aria-valuetext={`${visibleWidth} pixels`}
      aria-disabled={saving}
      tabIndex={0}
      onPointerDown={event => {
        if (saving || event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, startX: event.clientX, startWidth: visibleWidth, width: visibleWidth };
        setPreview(visibleWidth);
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId) return;
        active.width = clamp(active.startWidth + event.clientX - active.startX);
        setPreview(active.width);
      }}
      onPointerUp={event => { if (drag.current?.pointer === event.pointerId) finish(true); }}
      onPointerCancel={() => finish(false)}
      onLostPointerCapture={() => finish(false)}
      onDoubleClick={() => { if (!saving) void update({ sidebarWidth: SIDEBAR_WIDTH.default }); }}
      onKeyDown={event => {
        if (event.key === "Escape" && drag.current) { event.preventDefault(); finish(false); return; }
        if (saving || drag.current) return;
        const step = event.shiftKey ? 40 : 10;
        const next = event.key === "ArrowLeft" ? visibleWidth - step : event.key === "ArrowRight" ? visibleWidth + step
          : event.key === "Home" ? SIDEBAR_WIDTH.min : event.key === "End" ? maximum : null;
        if (next === null) return;
        event.preventDefault();
        void update({ sidebarWidth: clamp(next) });
      }}
    />
  </div>;
}
