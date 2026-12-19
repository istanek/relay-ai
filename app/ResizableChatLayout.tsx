"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SIDEBAR_WIDTH } from "@/lib/storage/uiPreferenceTypes";
import { useUiPreferences } from "./UiPreferences";

export default function ResizableChatLayout({ children, settings }: { children: ReactNode; settings: boolean }) {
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

  const [compact, setCompact] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 899px)");
    const sync = () => { setCompact(media.matches); setNavigationOpen(false); };
    sync(); media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const drawer = navigationOpen && compact && !settings;
  const expanded = compact ? drawer : !collapsed;
  useEffect(() => {
    if (!drawer) return;
    const background = shell.current?.querySelectorAll<HTMLElement>(".sp-topbar, .sp-main");
    background?.forEach(element => { element.inert = true; });
    shell.current?.querySelector<HTMLButtonElement>(".sp-sidebar button:not(:disabled)")?.focus();
    return () => background?.forEach(element => { element.inert = false; });
  }, [drawer]);
  const close = () => { setNavigationOpen(false); navigationToggle.current?.focus(); };
  const labels = ["sp-shell", preview !== null && "sp-sidebar-dragging", drawer && "sp-navigation-open",
    settings && "rs-settings", collapsed && "rs-collapsed"].filter(Boolean);
  return <div ref={shell} className={labels.join(" ")} style={{ "--sp-sidebar-width": `${visibleWidth}px` } as CSSProperties}
    onKeyDown={event => {
      if (!drawer) return;
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key !== "Tab" || !event.target || !(event.target as Element).closest("#conversation-sidebar, .sp-mobile-navigation")) return;
      const focusable = shell.current?.querySelectorAll<HTMLElement>("#conversation-sidebar :is(input,button):enabled");
      const last = focusable?.[focusable.length - 1];
      if (event.shiftKey && event.target === navigationToggle.current) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && event.target === last) { event.preventDefault(); navigationToggle.current?.focus(); }
    }}
    onClick={event => { if (drawer && (event.target as Element).closest("[data-navigate]")) close(); }}>
    <button type="button" ref={navigationToggle} className="sp-mobile-navigation"
      aria-label={expanded ? "Close navigation" : "Open navigation"} aria-expanded={expanded} aria-controls="conversation-sidebar"
      onClick={() => compact ? setNavigationOpen(!drawer) : setCollapsed(!collapsed)}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={drawer ? "m6 6 12 12M18 6 6 18" : compact ? "M4 6h16M4 12h16M4 18h16" : "M3 4h18v16H3zM10 4v16"} />
      </svg>
    </button>
    {drawer && <button type="button" tabIndex={-1} className="sp-navigation-backdrop" aria-label="Dismiss navigation" onClick={close} />}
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
