"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
type State = { available: boolean; name: string; maximized: boolean; minimizeHides: boolean };
const Caption = createContext<(value: string) => void>(() => {});
export function useWindowCaption(value: string) {
  const update = useContext(Caption);
  useEffect(() => { update(value); return () => update(""); }, [update, value]);
}

export default function DesktopTitleBar({ children }: { children: ReactNode }) {
  const [caption, setCaption] = useState("");
  return <Caption.Provider value={setCaption}><WindowControls caption={caption} />{children}</Caption.Provider>;
}

function WindowControls({ caption }: { caption: string }) {
  const [state, setState] = useState<State | null>(null), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void fetch('/api/desktop-window', { signal: controller.signal }).then(r => r.ok ? r.json() : null).then(value => {
      if (!controller.signal.aborted && value?.available) { setState(value); document.documentElement.dataset.windowControls = 'true'; }
    }).catch(() => {});
    refresh(); window.addEventListener('resize', refresh);
    return () => { controller.abort(); window.removeEventListener('resize', refresh); delete document.documentElement.dataset.windowControls; };
  }, []);
  const action = async (action: string) => {
    setError('');
    try {
      const r = await fetch('/api/desktop-window', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
      const value = await r.json(); if (!r.ok) throw Error(value.error); setState(value);
    } catch { setError('Window action failed. Try again.'); }
  };
  if (!state?.available) return null;
  return <header className="relay-titlebar" aria-label="Window controls">
    <span className="relay-titlebar-name">{caption || state.name}</span>
    {error && <span role="alert">{error}</span>}
    <button aria-label="Minimize window" aria-description={state.minimizeHides ? 'Hide window; reopen Relay from its launcher or tray' : undefined} onClick={() => void action('minimize')}>―</button>
    <button aria-label={state.minimizeHides ? state.maximized ? 'Exit full screen' : 'Full screen' : state.maximized ? 'Restore window' : 'Maximize window'} onClick={() => void action('maximize')}>{state.maximized ? '❐' : '□'}</button>
    <button className="relay-window-close" aria-label="Close window" onClick={() => void action('close')}>×</button>
  </header>;
}
