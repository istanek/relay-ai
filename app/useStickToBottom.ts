"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

/** How long following continues after an explicit jump or the end of a run, for late layout (receipts, images). */
const SETTLE_MS = 1500;
/** How long after wheel, key, touch or scrollbar input a scroll counts as the reader's own. */
const INTENT_MS = 500;
/** Within this distance of the bottom the reader is back at the newest line and following resumes. */
const REPIN_PX = 32;

/**
 * Keeps the chat on its newest line while the agent writes, and lets go the moment the reader scrolls up.
 *
 * The earlier version wrote scrollTop after every render of the page while a "within 60 px of the bottom" flag was
 * set. The page rendered on polls, keystrokes and every token, so a reader who started scrolling up was pulled back,
 * each write read the height of the whole chat, and with `scroll-behavior: smooth` every write became an animation
 * whose own scroll events switched following off. Now following reacts to size changes only: a ResizeObserver runs
 * after layout and before paint, with the reader's scroll already applied. The chat lets go when it actually moves
 * up and away from the newest line, whatever moved it (wheel, keys, Tab focus, text selection, a link, the
 * scrollbar); within the last 32 px only a scroll right after the reader's own input counts, so scroll anchoring
 * and clamping when content shrinks never do.
 *
 * Growth of the content is followed while `active` (a run is streaming) and briefly after a jump or the end of a
 * run; a resize of the viewport itself (composer, review panel) is followed whenever the reader is pinned. So a
 * "Run details" section expanded at the bottom of a finished chat opens in place instead of scrolling away.
 */
export function useStickToBottom(active: boolean) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  const activeRef = useRef(active);
  const settleUntil = useRef(0);
  const intentUntil = useRef(0);
  const lastTop = useRef(0);
  const jumpPending = useRef(false);

  const toBottom = useCallback(() => {
    const node = scrollerRef.current;
    if (!node) return;
    const max = node.scrollHeight - node.clientHeight;
    if (max - node.scrollTop > 1) node.scrollTop = max;
    lastTop.current = node.scrollTop;
  }, []);

  /** Show the newest line after the next commit and keep following while late layout settles (opening a chat, sending). */
  const jump = useCallback(() => {
    pinned.current = true; jumpPending.current = true; settleUntil.current = performance.now() + SETTLE_MS;
  }, []);
  /** An explicit jump to earlier content must stay there, including while a background run updates. */
  const pause = useCallback(() => {
    pinned.current = false; jumpPending.current = false; settleUntil.current = 0;
    lastTop.current = scrollerRef.current?.scrollTop ?? 0;
  }, []);

  useLayoutEffect(() => {
    // The receipt that closes a run arrives with the same commit that ends it; keep following it in.
    if (activeRef.current && !active) settleUntil.current = performance.now() + SETTLE_MS;
    activeRef.current = active;
  }, [active]);
  // After every commit, but only a ref check unless a jump was requested.
  useLayoutEffect(() => { if (jumpPending.current) { jumpPending.current = false; toBottom(); } });

  useEffect(() => {
    const node = scrollerRef.current, content = contentRef.current;
    if (!node || !content) return;
    let lastHeight = node.clientHeight;
    const distance = () => node.scrollHeight - node.clientHeight - node.scrollTop;
    const observer = new ResizeObserver(entries => {
      const height = node.clientHeight, reappeared = lastHeight === 0 && height > 0;
      lastHeight = height;
      // Hidden behind Settings or Tasks: keep the reader's place for when the chat comes back.
      if (height === 0) return;
      if (reappeared && !pinned.current) { node.scrollTop = lastTop.current; return; }
      const viewport = entries.some(entry => entry.target === node);
      if (pinned.current && (viewport || activeRef.current || performance.now() < settleUntil.current)) toBottom();
      // Growth that is not followed (e.g. "Run details" opened in a finished chat) leaves the reader above the bottom.
      else if (pinned.current) pinned.current = distance() <= REPIN_PX;
    });
    observer.observe(content); observer.observe(node);
    const intent = () => { intentUntil.current = Math.max(intentUntil.current, performance.now() + INTENT_MS); };
    // A nested scroller (the "Run activity" list, a wide code block) that takes this wheel: the chat does not move.
    const nestedTakes = (event: WheelEvent) => {
      for (let element = event.target as HTMLElement | null; element && element !== node; element = element.parentElement) {
        if (element.scrollHeight <= element.clientHeight) continue;
        const style = getComputedStyle(element);
        if (!/auto|scroll/.test(style.overflowY)) continue;
        if (element.scrollTop > 0 || style.overscrollBehaviorY !== "auto") return true;
      }
      return false;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return; // zoom
      intent();
      // Let go at once, before the scroll lands, so no update in between pulls the reader back.
      if (event.deltaY < 0 && node.scrollTop > 0 && !nestedTakes(event)) pinned.current = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"].includes(event.key)) intent();
    };
    // Opening a disclosure is an explicit request to read it. A native summary
    // click also covers Enter/Space, before toggle grows the transcript. Do not
    // follow that growth, even during streaming or the initial settle interval.
    const onDisclosure = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("summary")) pause();
    };
    // Held while a button is down inside the chat: selecting text past the edge and dragging the scrollbar scroll slowly.
    let held = false;
    const onPress = () => { held = true; intentUntil.current = Infinity; };
    const onRelease = () => { if (!held) return; held = false; intentUntil.current = performance.now() + INTENT_MS; };
    const onScroll = () => {
      if (node.clientHeight === 0) return;
      const top = node.scrollTop, away = distance() > REPIN_PX;
      if (top < lastTop.current - 1 && (away || (performance.now() < intentUntil.current && distance() > 2))) pinned.current = false;
      else if (!away) pinned.current = true;
      lastTop.current = top;
    };
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("pointerdown", onPress);
    node.addEventListener("click", onDisclosure);
    node.addEventListener("focusin", intent);
    node.addEventListener("touchmove", intent, { passive: true });
    node.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("pointerup", onRelease);
    document.addEventListener("pointercancel", onRelease);
    document.addEventListener("keydown", onKey);
    return () => {
      observer.disconnect();
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("pointerdown", onPress);
      node.removeEventListener("click", onDisclosure);
      node.removeEventListener("focusin", intent);
      node.removeEventListener("touchmove", intent);
      node.removeEventListener("scroll", onScroll);
      document.removeEventListener("pointerup", onRelease);
      document.removeEventListener("pointercancel", onRelease);
      document.removeEventListener("keydown", onKey);
    };
  }, [toBottom, pause]);

  return { scrollerRef, contentRef, jump, pause };
}
