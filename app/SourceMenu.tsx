"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

/** Place the floating panel in the top layer, even inside a scrolling or clipped composer. */
export function SourcePopover({ label, className, trigger, children, disabled }: {
  label: string; className: string; trigger: ReactNode; children: ReactNode; disabled?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = popup.current!;
    const position = () => {
      const box = anchor.current?.getBoundingClientRect();
      if (!box || !panel.matches(":popover-open")) return;
      const above = box.top > window.innerHeight - box.bottom;
      const space = above ? box.top : window.innerHeight - box.bottom;
      panel.style.maxHeight = `${space - 16}px`;
      panel.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - panel.offsetWidth - 8))}px`;
      panel.style.top = `${above ? box.top - panel.offsetHeight - 6 : box.bottom + 6}px`;
    };
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    window.addEventListener("resize", position);
    return () => { observer.disconnect(); window.removeEventListener("resize", position); };
  }, []);
  return <>
    <button type="button" className={className} aria-label={label} ref={anchor} popoverTarget={id} disabled={disabled}>
      {trigger}
    </button>
    <div popover="auto" ref={popup} id={id} className="rs-source-popover" role="group" aria-label={label}
      onToggle={event => {
        const panel = event.currentTarget;
        if (event.newState !== "open") return;
        panel.scrollTop = 0;
        const focusable = panel.querySelector<HTMLElement>(".rs-source-list button:not(:disabled), section");
        focusable?.focus({ preventScroll: true });
      }}
      onKeyDown={event => {
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)"));
        if (!items.length) return;
        event.preventDefault();
        const current = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : current + (event.key === "ArrowUp" ? -1 : 1);
        items[(next + items.length) % items.length]?.focus();
      }}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor.current) {
          event.currentTarget.hidePopover();
        }
      }}
      onClick={event => {
        const button = (event.target as HTMLElement).closest("button");
        if (!button || button.hasAttribute("data-keep-open")) return;
        event.currentTarget.hidePopover();
        anchor.current?.focus();
      }}>
      {children}
    </div>
  </>;
}

const paths = {
  attach: "M20 11 11 20a5.7 5.7 0 0 1-8-8l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L14 7",
  chrome: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c-6 6-6 14 0 20 6-6 6-14 0-20Z",
  snapshot: "M3 9V4h5M16 4h5v5M21 15v5h-5M8 20H3v-5M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  live: "M3 4h18v13H3zM8 21h8m-4-4v4m0-7V7m-3 3 3-3 3 3",
};

function SourceIcon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}

export default function SourceMenu({ open, onAttach, images, disabled, busy, pending, sharing, paired, imageSupport, onChooseModel }: {
  open(mode: "chrome" | "snapshot" | "live"): void; onAttach(): void; images?: boolean; disabled: boolean; busy: boolean;
  pending: boolean; sharing: boolean; paired: boolean; imageSupport?: boolean; onChooseModel?(): void;
}) {
  return <SourcePopover label="Add source" className="sp-attach rs-add-source" disabled={disabled || pending}
    trigger={<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10h14M10 3v14" stroke="currentColor" strokeWidth="1.7" /></svg>}>
    <div className="rs-source-list">
      <button type="button" onClick={onAttach} disabled={busy}>
        <SourceIcon name="attach" />{images ? "Attach image" : "Attach files"}
      </button>
      {sharing ? <p>Stop sharing to choose another screen or tab.</p> : <>
        <button type="button" aria-label="Chrome" onClick={() => open("chrome")}>
          <SourceIcon name="chrome" />Chrome{paired && <small>Paired · idle</small>}
        </button>
        <button type="button" onClick={() => open("snapshot")} disabled={busy || imageSupport === false}>
          <SourceIcon name="snapshot" />Screenshot
        </button>
        <button type="button" aria-label="Share screen" onClick={() => open("live")} disabled={imageSupport === false}>
          <SourceIcon name="live" />Share screen
        </button>
        {imageSupport === false && <p>This model cannot read images.
          {onChooseModel && <button type="button" onClick={onChooseModel}>Choose a vision model</button>}</p>}
      </>}
    </div>
  </SourcePopover>;
}
