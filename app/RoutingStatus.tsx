"use client";

import { useEffect, useState } from "react";

/**
 * What the composer says while the routing question is out. The question waits for its model like any other request, so
 * one that must load first, or that is answering another chat, takes a minute or more: after a few seconds the line
 * says so, instead of looking stuck.
 */
export default function RoutingStatus() {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaiting(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  return <span role="status">{waiting ? "Choosing who handles this task… its model is still loading or busy." : "Choosing who handles this task…"}</span>;
}
