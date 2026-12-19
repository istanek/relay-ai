"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Link } from "@/lib/client/teamMapLayout";
import { observeTransfers, teamTransfers, type Transfer } from "@/lib/client/teamTransfers";

const motionQuery = "(prefers-reduced-motion: reduce)";
const reducedMotion = () => window.matchMedia(motionQuery).matches;
function subscribeMotion(change: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

const DURATION = 1400;
export function useTeamMotion(links: Link[], running: boolean, stale: boolean) {
  const reduced = useSyncExternalStore(subscribeMotion, reducedMotion, () => true);
  const transfers = useMemo(() => teamTransfers(links), [links]);
  const history = useMemo(() => transfers.filter(event => event.at !== null), [transfers]);
  const previous = useRef<ReturnType<typeof observeTransfers>["current"] | null>(null);
  const [live, setLive] = useState<Transfer[]>([]);
  const [index, setIndex] = useState<number | null>(null);
  const timers = useRef(new Set<number>());

  useEffect(() => {
    const pending = timers.current;
    return () => { pending.forEach(id => window.clearTimeout(id)); pending.clear(); };
  }, []);
  useEffect(() => {
    const { fresh, current } = observeTransfers(previous.current, transfers, running);
    previous.current = current;
    if (reduced || stale || document.hidden) return;
    function later(fn: () => void, delay: number) {
      const timer = window.setTimeout(() => { timers.current.delete(timer); fn(); }, delay);
      timers.current.add(timer);
    }
    fresh.forEach((event, i) => {
      // Stagger a batch just enough to see the individual directions. Polling does not restart a flight.
      later(() => {
        if (document.hidden || reducedMotion()) return;
        setLive(active => [...active, event]);
        later(() => setLive(active => active.filter(item => item !== event)), DURATION + 50);
      }, Math.min(i * 125, 950));
    });
  }, [transfers, running, stale, reduced]);

  const available = !running && !stale && history.length > 0;
  const replay = available && index !== null ? history[index] : undefined;
  const advance = () => setIndex(value => (value ?? -1) + 1 < history.length ? (value ?? -1) + 1 : null);
  useEffect(() => {
    if (!replay || reduced) return;
    const timer = window.setTimeout(() => setIndex(value => value !== null && value + 1 < history.length ? value + 1 : null), DURATION + 120);
    return () => window.clearTimeout(timer);
  }, [replay, reduced, history.length]);
  const signals = reduced || stale ? [] : replay ? [replay] : live;
  const label = reduced ? !replay ? "Step through" : index === history.length - 1 ? "Finish" : "Next" : replay ? "Stop replay" : "Replay";
  return { signals, replay, available, label, index, count: history.length, toggle: replay && !reduced ? () => setIndex(null) : advance };
}

/** Follow the rendered curve, including when a wider layout moves either endpoint in flight. */
export function TransferSignal({ edge, path }: { edge: Link; path: string }) {
  const trail = useRef<SVGPathElement>(null), head = useRef<SVGGElement>(null), halo = useRef<SVGCircleElement>(null);
  useLayoutEffect(() => {
    const curve = trail.current!, dot = head.current!, glow = halo.current!;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / DURATION));
      const progress = Math.min(1, t / .84), distance = curve.getTotalLength();
      const p = curve.getPointAtLength(distance * progress);
      dot.setAttribute("transform", "translate(" + p.x + " " + p.y + ")");
      const arrival = Math.max(0, (t - .84) / .16);
      dot.style.opacity = String(Math.min(1, t * 10, 1 - arrival));
      glow.setAttribute("r", String(10 + 12 * arrival));
      const length = Math.min(distance * progress, 42, distance * .38);
      curve.setAttribute("stroke-dasharray", length + " " + (distance + 1));
      curve.setAttribute("stroke-dashoffset", String(length - distance * progress));
      curve.style.opacity = String((1 - arrival) * .68);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    tick(start);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <g className={"sp-team-signal " + edge.kind} data-link={edge.id}>
    <path d={path} ref={trail} stroke="var(--lane)" strokeWidth="4" strokeLinecap="round" fill="none" />
    <g ref={head}>
      <circle ref={halo} opacity=".22" r="10" />
      <circle r="5.5" stroke="var(--sp-bg)" strokeWidth="1.5" />
      <circle r="2" style={{ fill: "var(--sp-bg)" }} />
    </g>
  </g>;
}
