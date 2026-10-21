"use client";

import { useEffect, useRef } from "react";

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]:not([tabindex='-1'])";

/**
 * Keyboard behaviour for a page dialog drawn as a `role="dialog"` div rather than a `<dialog>`: focus moves into it
 * when it opens (to the control marked `data-autofocus`, else the first one), Tab and Shift+Tab stay inside it,
 * Escape closes it, and focus goes back where it was when it closes.
 *
 * "Delete chat", "Delete downloaded model", "Working folder" and the delete recovery had none of it: focus stayed on
 * the sidebar behind the overlay, Tab walked out into the page, and Escape did nothing (audit 2026-10-21). The
 * native `<dialog>`s (ChatSearch, RoutingConfirmation, PortableSettings) get this from the browser already.
 *
 * `close` is read at the moment Escape is pressed; pass undefined while the dialog must stay open (a delete in
 * flight). Returns the ref for the dialog element.
 */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(open: boolean, close?: () => void) {
  const dialog = useRef<T>(null);
  const onClose = useRef(close);
  useEffect(() => { onClose.current = close; });
  useEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const controls = () => [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(control => control.getClientRects().length > 0);
    (node.querySelector<HTMLElement>("[data-autofocus]") ?? controls()[0] ?? node).focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!onClose.current || event.defaultPrevented) return;
        event.preventDefault(); event.stopPropagation(); onClose.current();
        return;
      }
      if (event.key !== "Tab") return;
      const list = controls(), first = list[0], last = list.at(-1);
      if (!first || !last) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || !node.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !node.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    node.addEventListener("keydown", onKey);
    return () => { node.removeEventListener("keydown", onKey); if (previous?.isConnected) previous.focus(); };
  }, [open]);
  return dialog;
}
