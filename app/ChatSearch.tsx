"use client";

import { useEffect, useRef, useState } from "react";
import type { ConversationSearchResult } from "@/lib/storage/conversationSearch";
import styles from "./chatSearch.module.css";

export type ChatSearchResult = ConversationSearchResult;
type Results = { query: string; results: ChatSearchResult[]; truncated: boolean };

export default function ChatSearch({ onSelect, onClose }: {
  onSelect: (result: ChatSearchResult) => Promise<string | null>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const alive = useRef(true), selection = useRef(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false), [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const text = query.normalize("NFC").replace(/\s+/gu, " ").trim();
  useEffect(() => {
    alive.current = true;
    const node = dialog.current, previous = document.activeElement as HTMLElement | null;
    node?.showModal(); input.current?.focus();
    return () => { alive.current = false; node?.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFound(null); setError(""); setLoading(text.length >= 2);
    if (text.length < 2) return () => controller.abort();
    const timer = setTimeout(() => {
      fetch(`/api/conversations?search=${encodeURIComponent(text)}&limit=40`, { cache: "no-store", signal: controller.signal })
        .then(async response => {
          const data = await response.json();
          if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Could not search chats. Try again.");
          if (data.query !== text || !Array.isArray(data.results)) throw new Error("The search returned an invalid response. Try again.");
          if (!controller.signal.aborted) setFound(data as Results);
        }).catch(caught => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not search chats. Try again."); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [text]);
  const choose = async (result: ChatSearchResult) => {
    if (selection.current) return;
    selection.current = true; setOpening(true); setError("");
    try {
      const failure = await onSelect(result);
      if (failure && alive.current) setError(failure);
    } catch { if (alive.current) setError("Could not open this chat. Try again."); }
    finally { selection.current = false; if (alive.current) setOpening(false); }
  };
  const results = found?.query === text ? found.results : [];
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="chat-search-heading"
    onCancel={event => { event.preventDefault(); if (!opening) onClose(); }}
    onKeyDown={event => {
      if (opening || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
      const buttons = [...(dialog.current?.querySelectorAll<HTMLButtonElement>("[data-search-result]") ?? [])];
      if (!buttons.length) return;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? Math.min(current + 1, buttons.length - 1) : current - 1;
      event.preventDefault(); if (next < 0) input.current?.focus(); else buttons[next].focus();
    }}>
    <header><h2 id="chat-search-heading">Search chats</h2><button type="button" className={styles.close} aria-label="Close search" disabled={opening} onClick={onClose}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="m6 6 12 12M18 6 6 18" /></svg></button></header>
    <label className={styles.field}><span className={styles.hint}>All chats and bots</span><input ref={input} type="search" aria-label="Search all chats" placeholder="Search titles and messages" value={query} maxLength={160} disabled={opening}
      onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing && results[0]) { event.preventDefault(); void choose(results[0]); } }} /></label>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.results} aria-busy={loading || opening}>
      <p className={styles.hint} role="status">{opening ? "Opening chat…" : loading ? "Searching…" : text.length < 2 ? "Type at least two characters." : !error && !results.length ? "No chats found." : found?.truncated ? "Showing the first 40 matches. Refine your search to see more." : !error ? `${results.length} ${results.length === 1 ? "match" : "matches"}` : ""}</p>
      {results.length > 0 && <ul>{results.map((result, index) => <li key={`${result.conversationId}:${result.messageId ?? "title"}`}>
        <button type="button" data-search-result={index} disabled={opening} onClick={() => void choose(result)}>
          <strong>{result.title}</strong><span className={styles.meta}>{result.botName}{result.role === "user" ? " · Your message" : result.role === "assistant" ? " · Response" : " · Chat title"}</span>
          <span className={styles.snippet}>{result.snippet}</span>
        </button></li>)}</ul>}
    </div>
  </dialog>;
}
