"use client";

import { useEffect, useState } from "react";

/** Routing is a cancellable preflight, not a started task. The draft remains in the composer. */
export default function RoutingProgress({ onCancel }: { onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return <div className="sp-routing-progress">
    <div role="status"><strong>Choosing who handles this task…</strong>
      <span>{seconds >= 5 ? `Waiting for the routing service · ${seconds}s. Your task has not started yet.` : "Checking the available team. Your draft is saved."}</span></div>
    <button type="button" className="sp-btn" onClick={onCancel}>Cancel routing</button>
  </div>;
}
