"use client";

import { useEffect, useState } from "react";
import { routingProgressText } from "@/lib/client/routingConfirmation";

/**
 * Routing is a cancellable preflight, not a started task. The draft remains in the composer. The card counts the
 * seconds of a wait and says why the answer is late; both lines are one status (routingProgressText).
 */
export default function RoutingProgress({ onCancel }: { onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const { heading, detail } = routingProgressText(seconds);
  return <div className="sp-routing-progress">
    <div role="status"><strong>{heading}</strong><span>{detail}</span></div>
    <button type="button" className="sp-btn" onClick={onCancel}>Cancel routing</button>
  </div>;
}
