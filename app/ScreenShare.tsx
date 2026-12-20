"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import SourceMenu, { SourcePopover } from "./SourceMenu";
import { waitForScreenFrame, captureScreenFrame, NextScreenFrameTimeoutError, ScreenFrameUnavailableError } from "./screenFrames";
import { chromeEndBanner, chromeExtensionOutdatedBanner, type ChromeReadEnd } from "@/lib/integrations/chromeReadEnd";
import { CHROME_PAIRED_CONFIRMATION, chromePairedConfirmed } from "@/lib/client/chromePairing";

type Source = { id: string; name: string };
type RestorableWindow = { token: string; name: string; application: string };
type SourceList = { sources: Source[]; restorableWindows?: RestorableWindow[] };
type InputApproval = "each_action" | "session";
type ControlStatus = { controlEnabled: boolean; inputApproval?: InputApproval; terminal?: boolean; integratedTerminal?: boolean };
const terminalKind = (status: ControlStatus) => !status.controlEnabled ? null : status.terminal === true ? "shell" : status.integratedTerminal === true ? "editor" : null;
type ChromeReadRequest = { requestId: string; conversationId: string; botId: string; expiresAt: number; replaceSourceId?: string };
type SharedSession = { kind: "native" | "chrome"; stream?: MediaStream; video?: HTMLVideoElement; controller: AbortController; id?: string; conversationId?: string; botId?: string; sourceId?: string; pairingId?: string; automatic?: ChromeReadRequest; paused?: boolean; pauseRequested?: boolean; timer?: ReturnType<typeof setTimeout>; requestFrame?(requestId: string): void };
type ChromePairing = { pairingId: string; conversationId: string; botId: string; automatic?: ChromeReadRequest; controller: AbortController; timer?: ReturnType<typeof setTimeout>; expiresAt?: number };
type ChromeInvitation = { code: string; expiresAt: number; remembered?: boolean };
type ChromeCapabilities = { chromeTabSupported?: boolean; chromeBrowserPaired?: boolean; chromeExtension?: { expected: string; running: string; outdated: boolean } | null };
export type ScreenShareHandle = { stop(end?: ChromeReadEnd): Promise<void> };
/**
 * `leaving`: the page is going away (closed, reloaded, its renderer lost). The browser then completes the request on its
 * own (keepalive). A request that dies with the page before its route has read the body makes Next 16.4 raise "aborted"
 * (ECONNRESET) as an uncaught exception in the app's process: after the proxy has run, replaceRequestBody in
 * next/dist/server/body-streams.js leaves the request without an error listener.
 */
async function request<T>(body: object, signal?: AbortSignal, leaving = false): Promise<T> {
  const action = (body as { action?: string }).action;
  const timeout = AbortSignal.timeout(action === "chromeCapture" ? 12000 : action === "frame" || action === "pause" || action === "availability" || action === "chromeStatus" || action === "chromeCapabilities" ? 5000 : 30000);
  const response = await fetch("/api/screen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: leaving,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Screen sharing failed.");
  return data;
}

function frame(video: HTMLVideoElement, bitmap?: ImageBitmap | null) {
  const width = bitmap?.width ?? video.videoWidth, height = bitmap?.height ?? video.videoHeight;
  if (!width || !height || !bitmap && video.readyState < 2) throw new Error("The selected window is not supplying an image. Restore it or choose another window.");
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement("canvas"); canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare the screen image.");
  context.drawImage(bitmap ?? video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

export default forwardRef<ScreenShareHandle, {
  sourceTarget: HTMLSpanElement | null; onAttach(): void; botName: string; imagesOnly?: boolean;
  disabled: boolean; snapshotDisabled: boolean; botId: string; conversationId?: string; scope?: string; model?: { endpoint: string; model: string } | null; onChooseModel?(): void;
  ensureConversation(): Promise<string>; onSnapshot(file: File): Promise<void>; onError(message: string): void;
}>(function ScreenShare({
  disabled, snapshotDisabled, botId, conversationId: visibleConversationId, scope, model, onChooseModel,
  ensureConversation, onSnapshot, onError, sourceTarget, onAttach, botName, imagesOnly,
}, ref) {
  const [picker, setPicker] = useState<"chrome" | "snapshot" | "live" | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceError, setSourceError] = useState("");
  const [restorable, setRestorable] = useState<RestorableWindow[]>([]);
  const [pending, setPending] = useState(false);
  const [sharing, setSharing] = useState("");
  const [paused, setPaused] = useState(false);
  const [preview, setPreview] = useState("");
  const [filter, setFilter] = useState("");
  const [canControlWindow, setCanControlWindow] = useState(false);
  const [canShareChrome, setCanShareChrome] = useState(false);
  const [chromeBrowserPaired, setChromeBrowserPaired] = useState(false);
  // A browser was paired here and nothing has been stopped or opened since: the page says so (lib/client/chromePairing.ts).
  const [justPaired, setJustPaired] = useState(false);
  // An older Relay Tab still running after its files were replaced (electron/chrome-tab-bridge.js). Kept until a later
  // session reports the bundled version, so the cause stays visible after that tab disconnects.
  const [extensionOutdated, setExtensionOutdated] = useState<{ expected: string; running: string } | null>(null);
  const [chromePair, setChromePair] = useState<ChromeInvitation | null>(null);
  const [automaticPending, setAutomaticPending] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [forgetConfirm, setForgetConfirm] = useState(false);
  const [monitorExcludesApp, setMonitorExcludesApp] = useState(false);
  // Linux Wayland: the desktop portal's own dialog chooses the screen or window (electron/screen-sharing.js).
  const [systemPicker, setSystemPicker] = useState(false);
  const [control, setControl] = useState(false);
  const [inputApproval, setInputApproval] = useState<InputApproval>("each_action");
  // The server keeps typing and Enter in a terminal window, and Enter in an editor with a terminal panel, on per-action
  // approval (lib/integrations/sharedScreen.ts); say so here.
  const [terminal, setTerminal] = useState<"shell" | "editor" | null>(null);
  const [controlPending, setControlPending] = useState(false);
  const [modelSupportsImages, setModelSupportsImages] = useState<boolean>();
  const session = useRef<SharedSession | null>(null);
  const chromePairing = useRef<ChromePairing | null>(null);
  const automaticReader = useRef<(request: ChromeReadRequest) => void>(() => {});
  const revision = useRef(0);
  const pickerOperation = useRef<symbol | null>(null);
  const pickerOpener = useRef<HTMLElement | null>(null);
  const pairingCode = useRef<HTMLElement | null>(null);
  const controlChange = useRef({ revision: 0, pending: false });
  const mounted = useRef(true);
  const stop = useCallback(async (end: ChromeReadEnd = { reason: "user_stopped" }) => {
    const stoppedRevision = ++revision.current;
    pickerOperation.current = null;
    controlChange.current = { revision: controlChange.current.revision + 1, pending: false };
    const previous = session.current; session.current = null;
    const pairing = chromePairing.current; chromePairing.current = null;
    const automatic = pairing?.automatic ?? previous?.automatic;
    const leaving = end.reason === "app_interrupted";
    // The real cause goes with it. Every stop used to report "cancelled", which reached the model as "the selected
    // chat, bot or model changed" even when the extension had ended the session itself (lib/integrations/chromeReadEnd.ts).
    if (automatic) void request({ action: "chromeAutoResult", ...automatic, reason: end.reason, ...(end.code ? { code: end.code } : {}) }, undefined, leaving).catch(() => {});
    if (pairing) { pairing.controller.abort(); clearTimeout(pairing.timer); }
    if (previous) { previous.controller.abort(); clearTimeout(previous.timer); previous.stream?.getTracks().forEach(track => track.stop()); if (previous.video) previous.video.srcObject = null; }
    if (mounted.current) { setSharing(""); setPaused(false); setPreview(""); setPicker(null); setPending(false); setChromePair(null); setAutomaticPending(false); setCodeCopied(false); setForgetConfirm(false); setControl(false); setInputApproval("each_action"); setTerminal(null); setControlPending(false); }
    // A pairing stays confirmed until the next thing is done: opening a source dialog and leaving the chat or the bot
    // stop here first, and a tab that connected on a page request stops here when its share ends.
    if (mounted.current) setJustPaired(false);
    const canceled = pairing ?? (previous?.pairingId && previous.conversationId && previous.botId ? { pairingId: previous.pairingId, conversationId: previous.conversationId, botId: previous.botId } : null);
    // A pairing has no share to stop yet. Its scoped cancel and a late start's
    // exact-id cleanup must never stop a replacement that connected meanwhile.
    if (canceled) await request({ action: "chromeCancel", pairingId: canceled.pairingId, conversationId: canceled.conversationId, botId: canceled.botId }, undefined, leaving).catch(() => {});
    if (previous?.id) await request({ action: "stop", id: previous.id }, undefined, leaving).catch(() => {});
    else if (!canceled && revision.current === stoppedRevision) await request({ action: "stop" }, undefined, leaving).catch(() => {});
  }, []);
  const closePicker = () => {
    const opener = pickerOpener.current, closing = revision.current + 1;
    void stop();
    // Closing is local and immediate; late bridge cleanup must not steal focus.
    requestAnimationFrame(() => { if (mounted.current && revision.current === closing && opener?.isConnected) opener.focus(); });
  };
  const chooseModelFromPicker = () => {
    const closing = revision.current + 1;
    void stop();
    requestAnimationFrame(() => { if (mounted.current && revision.current === closing) onChooseModel?.(); });
  };
  useEffect(() => { if (chromePair) pairingCode.current?.focus(); }, [chromePair]);
  useImperativeHandle(ref, () => ({ stop }), [stop]);
  useEffect(() => { void stop({ reason: "chat_changed" }); }, [scope, botId, stop]);
  useEffect(() => {
    const automatic = chromePairing.current?.automatic ?? session.current?.automatic;
    if (automatic && (automatic.conversationId !== visibleConversationId || automatic.botId !== botId)) void stop({ reason: "chat_changed" });
  }, [visibleConversationId, botId, stop]);
  // A change of model ends what was shared for the previous one, which may not read images. The first model the page
  // learns at startup replaces none: stopping there would cancel a picker opened while models are still being found,
  // since an opening picker gives up when its revision moves.
  const modelKey = model ? JSON.stringify([model.endpoint, model.model]) : "";
  const sharedModel = useRef(modelKey);
  useEffect(() => {
    const previous = sharedModel.current; sharedModel.current = modelKey;
    setModelSupportsImages(undefined);
    if (previous && previous !== modelKey) void stop({ reason: "model_changed" });
  }, [modelKey, stop]);
  useEffect(() => {
    mounted.current = true;
    // Render-process loss, suspend, lock and a closing page: Relay itself went away, not the user's choice.
    const ended = () => { void stop({ reason: "app_interrupted" }); };
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; requestId?: string }>).detail;
      if (detail?.id === session.current?.id && typeof detail?.requestId === "string") session.current?.requestFrame?.(detail.requestId);
    };
    const chromeRequest = (event: Event) => {
      const detail = (event as CustomEvent<ChromeReadRequest>).detail;
      if (detail && typeof detail.requestId === "string" && typeof detail.conversationId === "string" && typeof detail.botId === "string" && typeof detail.expiresAt === "number") automaticReader.current(detail);
    };
    const cancelChromeRequest = (event: Event) => {
      const detail = (event as CustomEvent<ChromeReadRequest>).detail;
      const automatic = chromePairing.current?.automatic ?? session.current?.automatic;
      if (automatic && detail?.requestId === automatic.requestId && detail.conversationId === automatic.conversationId && detail.botId === automatic.botId) void stop({ reason: "cancelled" });
    };
    window.addEventListener("fixer-screen-stop", ended);
    window.addEventListener("relay-screen-frame-request", refresh);
    window.addEventListener("relay-chrome-request", chromeRequest);
    window.addEventListener("relay-chrome-request-cancel", cancelChromeRequest);
    window.addEventListener("pagehide", ended);
    return () => { mounted.current = false; window.removeEventListener("fixer-screen-stop", ended); window.removeEventListener("relay-screen-frame-request", refresh); window.removeEventListener("relay-chrome-request", chromeRequest); window.removeEventListener("relay-chrome-request-cancel", cancelChromeRequest); window.removeEventListener("pagehide", ended); void stop(); };
  }, [stop]);
  useEffect(() => {
    const disconnected = (event: Event) => {
      const { sourceId, reason } = (event as CustomEvent<{ sourceId?: string; reason?: string }>).detail ?? {};
      // An automatic read's tab can connect and end again before this page's next status poll has seen it: there is
      // no session yet, only the pending request. The bridge holds one session at a time, so the end is that one's.
      const connecting = !session.current && Boolean(chromePairing.current?.automatic);
      if (!connecting && (session.current?.kind !== "chrome" || !sourceId || sourceId !== session.current.sourceId)) return;
      void stop({ reason: "sharing_ended", ...(reason ? { code: reason } : {}) });
      onError(reason === "action_timeout" ? "Chrome input was interrupted. Its result is uncertain; no action was retried. Browser pairing is still saved."
        : chromeEndBanner(reason));
    };
    window.addEventListener("relay-chrome-disconnected", disconnected);
    return () => window.removeEventListener("relay-chrome-disconnected", disconnected);
  }, [onError, stop]);
  useEffect(() => {
    const reported = (event: Event) => {
      const detail = (event as CustomEvent<{ expected?: unknown; running?: unknown; outdated?: unknown }>).detail;
      if (typeof detail?.expected !== "string" || typeof detail.running !== "string") return;
      setExtensionOutdated(detail.outdated === true ? { expected: detail.expected, running: detail.running } : null);
    };
    window.addEventListener("relay-chrome-extension", reported);
    return () => window.removeEventListener("relay-chrome-extension", reported);
  }, []);

  const open = async (mode: "chrome" | "snapshot" | "live") => {
    if (disabled || pending || pickerOperation.current) return;
    // Switching from the native dialog to Chrome keeps the original opener;
    // the intermediate dialog button disappears as soon as it is closed.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !focused.closest(".rs-screen-picker")) {
      pickerOpener.current = sourceTarget?.querySelector<HTMLButtonElement>(".rs-add-source") ?? focused;
    }
    const operation = Symbol();
    const opening = revision.current + 1;
    const stopping = stop();
    pickerOperation.current = operation;
    await stopping;
    if (!mounted.current || revision.current !== opening) {
      if (pickerOperation.current === operation) pickerOperation.current = null;
      return;
    }
    const ticket = revision.current;
    onError("");
    setPicker(mode); setPending(true); setSources([]); setRestorable([]); setSourceError(""); setFilter("");
    let nativeReady = false;
    try {
      const capability = await request<ChromeCapabilities & { supportsImages?: boolean | null; windowControlSupported?: boolean; monitorExcludesApp?: boolean; systemPicker?: boolean }>({ action: mode === "chrome" ? "chromeCapabilities" : "capabilities", ...(mode === "chrome" ? {} : model) });
      if (!mounted.current || revision.current !== ticket) return;
      if (capability.chromeExtension) setExtensionOutdated(capability.chromeExtension.outdated ? { expected: capability.chromeExtension.expected, running: capability.chromeExtension.running } : null);
      setCanShareChrome(capability.chromeTabSupported === true);
      setChromeBrowserPaired(capability.chromeBrowserPaired === true);
      // Browser setup is separate from capture. Do not enumerate native windows
      // or erase previously learned vision capability when this status omits it.
      if (mode === "chrome") return;
      setModelSupportsImages(capability.supportsImages ?? undefined);
      setCanControlWindow(capability.windowControlSupported === true);
      setMonitorExcludesApp(capability.monitorExcludesApp === true);
      setSystemPicker(capability.systemPicker === true);
      if (capability.supportsImages === false) { setPicker(null); onError("This model cannot read images. Choose a vision model before sharing."); return; }
      nativeReady = true;
      const data = await request<SourceList>({ action: "sources" });
      if (mounted.current && revision.current === ticket) { setSources(data.sources); setRestorable(data.restorableWindows ?? []); }
    } catch (error) {
      if (mounted.current && revision.current === ticket) {
        const message = error instanceof Error ? error.message : mode === "chrome" ? "Could not read Chrome pairing status." : "Could not list windows.";
        // A native picker may retry source enumeration only after its model
        // capability check passed; a failed check cannot be bypassed by Refresh.
        if (mode !== "chrome" && !nativeReady) { setPicker(null); onError(message); }
        else setSourceError(message);
      }
    }
    finally {
      if (pickerOperation.current === operation) pickerOperation.current = null;
      if (mounted.current && revision.current === ticket) setPending(false);
    }
  };

  const refreshSources = useCallback(async () => {
    if (picker !== "snapshot" && picker !== "live" || pending || pickerOperation.current || chromePairing.current) return;
    const operation = Symbol();
    pickerOperation.current = operation;
    const ticket = ++revision.current;
    setPending(true); setSources([]); setRestorable([]); setSourceError(""); onError("");
    try {
      const data = await request<SourceList>({ action: "sources" });
      if (mounted.current && revision.current === ticket) { setSources(data.sources); setRestorable(data.restorableWindows ?? []); }
    } catch (error) {
      if (mounted.current && revision.current === ticket) setSourceError(error instanceof Error ? error.message : "Could not refresh windows.");
    } finally {
      if (pickerOperation.current === operation) pickerOperation.current = null;
      if (mounted.current && revision.current === ticket) setPending(false);
    }
  }, [picker, pending, onError]);

  // The user may restore/maximize a window outside Relay while this list is open.
  // Refresh metadata on return; never restart an active capture or clear a filter.
  // Not with the system picker: closing its dialog returns focus here, and a refresh would open the dialog again.
  useEffect(() => {
    if (picker !== "snapshot" && picker !== "live" || pending || chromePair || systemPicker) return;
    const refreshOnReturn = () => { if (document.visibilityState === "visible") void refreshSources(); };
    window.addEventListener("focus", refreshOnReturn);
    return () => window.removeEventListener("focus", refreshOnReturn);
  }, [picker, pending, chromePair, systemPicker, refreshSources]);

  const restoreWindow = async (token: string) => {
    if (picker !== "snapshot" && picker !== "live" || pending || pickerOperation.current) return;
    const operation = Symbol();
    pickerOperation.current = operation;
    const ticket = ++revision.current;
    setPending(true); setSources([]); setRestorable([]); onError("");
    try {
      await request({ action: "restoreWindow", token });
      if (!mounted.current || revision.current !== ticket) return;
      const data = await request<SourceList>({ action: "sources" });
      if (mounted.current && revision.current === ticket) { setSources(data.sources); setRestorable(data.restorableWindows ?? []); }
    } catch (error) {
      if (mounted.current && revision.current === ticket) onError(error instanceof Error ? error.message : "Could not restore the window.");
    } finally {
      if (pickerOperation.current === operation) pickerOperation.current = null;
      if (mounted.current && revision.current === ticket) setPending(false);
    }
  };

  const pairChromeTab = async (automatic?: ChromeReadRequest) => {
    if (automatic?.replaceSourceId) {
      const previous = session.current, beforeStop = revision.current;
      if (disabled || pending || picker || pickerOperation.current || chromePairing.current ||
        visibleConversationId !== automatic.conversationId || botId !== automatic.botId || Date.now() >= automatic.expiresAt ||
        previous?.kind !== "chrome" || previous.sourceId !== automatic.replaceSourceId ||
        previous.conversationId !== automatic.conversationId || previous.botId !== automatic.botId) {
        const reason = visibleConversationId !== automatic.conversationId || botId !== automatic.botId ? "not_visible" : Date.now() >= automatic.expiresAt ? "expired" : "busy";
        await request({ action: "chromeAutoResult", ...automatic, reason }).catch(() => {});
        return;
      }
      // A new page request may replace only this exact tab.
      // Stop removes the old input grant; the replacement always starts read-only.
      await stop({ reason: "busy" });
      if (!mounted.current || revision.current !== beforeStop + 1) {
        // Something else stopped the page meanwhile (a chat, bot or model switch, a lock). "busy" would claim another
        // source is still selected; the neutral cause is the true one here (review, 2026-10-20).
        await request({ action: "chromeAutoResult", ...automatic, reason: "cancelled" }).catch(() => {});
        return;
      }
    }
    if (automatic ? disabled || visibleConversationId !== automatic.conversationId || botId !== automatic.botId || Date.now() >= automatic.expiresAt || !!session.current || !!picker || pending || !!pickerOperation.current || !!chromePairing.current
      : picker !== "chrome" || !canShareChrome || pending || !!pickerOperation.current || !!chromePairing.current) {
      if (automatic) {
        const reason = visibleConversationId !== automatic.conversationId || botId !== automatic.botId ? "not_visible" : Date.now() >= automatic.expiresAt ? "expired" : "busy";
        await request({ action: "chromeAutoResult", ...automatic, reason }).catch(() => {});
      }
      return;
    }
    const operation = Symbol(), ticket = revision.current;
    pickerOperation.current = operation;
    const fresh = () => mounted.current && revision.current === ticket;
    setPending(true); setCodeCopied(false); onError("");
    if (automatic) setAutomaticPending(true);
    let pairing: ChromePairing | null = null;
    // What the model is told if this fails before a tab connects. "unavailable" says pairing is saved, which is
    // untrue when the pairing could not be used, so that case names itself.
    let failure: ChromeReadEnd["reason"] = "unavailable";
    try {
      const conversationId = automatic?.conversationId ?? await ensureConversation();
      if (!fresh()) return;
      pairing = { pairingId: automatic?.requestId ?? crypto.randomUUID(), conversationId, botId, automatic, controller: new AbortController() };
      const ownedPairing = pairing;
      chromePairing.current = pairing;
      const credentials = { pairingId: pairing.pairingId, conversationId, botId };
      const pairIsCurrent = () => fresh() && chromePairing.current === ownedPairing && !ownedPairing.controller.signal.aborted;
      const paired = await request<ChromeInvitation>({ action: "chromePair", ...credentials, automatic: Boolean(automatic), browserOnly: !automatic }, pairing.controller.signal);
      if (!pairIsCurrent()) return;
      pairing.expiresAt = paired.expiresAt;
      if (automatic && !paired.remembered) {
        failure = "not_paired";
        throw new Error("Open Add source > Chrome and choose Pair Chrome browser once. Afterwards, page requests connect automatically.");
      }
      if (!automatic) setChromePair(paired);
      setPending(false);
      const connect = async (source: Source) => {
        const active: SharedSession = { kind: "chrome", controller: new AbortController(), conversationId, botId, sourceId: source.id, pairingId: ownedPairing.pairingId, automatic };
        session.current = active;
        const started = await request<{ id: string }>({ action: "start", source: source.name, ...credentials }, ownedPairing.controller.signal);
        if (!pairIsCurrent() || session.current !== active) {
          active.controller.abort();
          await request({ action: "stop", id: started.id }).catch(() => {});
          return;
        }
        active.id = started.id;
        chromePairing.current = null; clearTimeout(ownedPairing.timer);
        setChromePair(null); setSharing(source.name); setPicker(null); setPending(false); setPaused(false);
        let refreshing = false, requestedFrame: string | undefined;
        const sessionIsCurrent = () => fresh() && session.current === active && !active.controller.signal.aborted;
        // A read pause can keep tab control on the server (lib/integrations/sharedScreen.ts): show the grant it reports, so the user
        // can still stop it, and drop it only when the server did. `current`: no control change raced this answer.
        const showChromePaused = (status?: ControlStatus, current = false) => {
          active.paused = true;
          setPaused(true); setPreview("");
          if (status?.controlEnabled) {
            if (current) { setControl(true); setInputApproval(status.inputApproval === "session" ? "session" : "each_action"); }
            return;
          }
          controlChange.current = { revision: controlChange.current.revision + 1, pending: false };
          setControl(false); setInputApproval("each_action"); setControlPending(false);
        };
        const refresh = async () => {
          if (!sessionIsCurrent() || refreshing) return;
          refreshing = true; clearTimeout(active.timer);
          const requestId = requestedFrame; requestedFrame = undefined;
          const controlTicket = controlChange.current.revision, controlWasPending = controlChange.current.pending;
          try {
            const status = await request<ControlStatus & { data?: string; updated: boolean; paused?: boolean; retrying?: boolean }>({ action: "chromeCapture", id: active.id, conversationId, botId, ...(requestId ? { requestId } : {}) }, active.controller.signal);
            if (!sessionIsCurrent()) return;
            if (status.retrying && !status.paused) { requestedFrame = requestedFrame ?? requestId; return; }
            if (status.paused) {
              requestedFrame = requestedFrame ?? requestId;
              showChromePaused(status, !controlWasPending && !controlChange.current.pending && controlChange.current.revision === controlTicket);
            } else {
              if (!status.updated || !status.data) throw new Error("Chrome did not return a fresh tab image.");
              active.paused = false; setPaused(false); setPreview(status.data);
              if (active.automatic) {
                const completed = await request<{ accepted: boolean }>({ action: "chromeAutoResult", ...active.automatic, id: active.id }, active.controller.signal);
                if (!sessionIsCurrent()) return;
                if (!completed.accepted) { await stop({ reason: "capture_failed" }); return; }
                active.automatic = undefined;
                setAutomaticPending(false);
              }
              if (!controlWasPending && !controlChange.current.pending && controlChange.current.revision === controlTicket) {
                setControl(status.controlEnabled); setInputApproval(status.controlEnabled && status.inputApproval === "session" ? "session" : "each_action");
              }
            }
          } catch (error) {
            if (sessionIsCurrent()) {
              if (error instanceof TypeError || error instanceof DOMException && error.name === "TimeoutError") {
                // A timed-out read must not turn into an explicit disconnect.
                // Stop/scope changes still abort the session synchronously.
                requestedFrame = requestedFrame ?? requestId;
                active.paused = true; setPaused(true); setPreview("");
                const pauseTicket = controlChange.current.revision;
                const paused = await request<ControlStatus>({ action: "pause", id: active.id, conversationId, botId, reason: "chrome_read_unavailable" }, active.controller.signal).catch(() => undefined);
                if (sessionIsCurrent()) showChromePaused(paused, !controlChange.current.pending && controlChange.current.revision === pauseTicket);
              } else { await stop({ reason: "capture_failed" }); onError(error instanceof Error ? error.message : "Chrome tab sharing ended. Browser pairing is still saved."); }
            }
          } finally {
            refreshing = false;
            if (sessionIsCurrent()) active.timer = setTimeout(() => void refresh(), requestedFrame && !active.paused ? 0 : 3000);
          }
        };
        active.requestFrame = requestId => { requestedFrame = requestId; clearTimeout(active.timer); void refresh(); };
        await refresh();
      };
      const poll = async () => {
        if (!pairIsCurrent()) return;
        try {
          if (Date.now() >= Math.min(paired.expiresAt, automatic?.expiresAt ?? Infinity)) throw new Error(automatic ? "Chrome did not answer the page request. Keep Chrome open on a normal website with automatic reading enabled in Relay Tab. If it still does not connect, the extension may be paired with another Relay or Fixer, or its pairing was removed: open Add source > Chrome in Relay and pair the browser again." :"The pairing code expired. Choose Add source > Chrome > Pair Chrome browser to get a new code.");
          const status = await request<{ state: "idle" | "pairing" | "paired" | "connected"; source?: Source }>({ action: "chromeStatus", ...credentials }, ownedPairing.controller.signal);
          if (!pairIsCurrent()) return;
          if (status.state === "paired" && !automatic) {
            // This stop closes the dialog, with nobody's click. The page then says that the browser is paired: after
            // the stop, which clears what the bar said, and only if nothing else was begun while the stop ran.
            const closing = revision.current + 1;
            await stop();
            if (mounted.current) setChromeBrowserPaired(true);
            if (mounted.current && revision.current === closing) setJustPaired(true);
            return;
          }
          if (status.state === "connected" && status.source) { await connect(status.source); return; }
          if (status.state === "idle") throw new Error("Chrome pairing ended. Choose Add source > Chrome > Pair Chrome browser to try again.");
          ownedPairing.timer = setTimeout(() => void poll(), 1000);
        } catch (error) {
          if (pairIsCurrent()) { await stop({ reason: "pairing_ended" }); onError(error instanceof Error ? error.message : "Could not connect the Chrome tab."); }
        }
      };
      void poll();
    } catch (error) {
      if (fresh()) { await stop({ reason: failure }); onError(error instanceof Error ? error.message : "Could not prepare Chrome tab sharing."); }
    } finally {
      if (pairing && !fresh()) {
        pairing.controller.abort(); clearTimeout(pairing.timer);
        await request({ action: "chromeCancel", pairingId: pairing.pairingId, conversationId: pairing.conversationId, botId: pairing.botId }).catch(() => {});
      }
      if (pickerOperation.current === operation) pickerOperation.current = null;
      if (fresh()) setPending(false);
    }
  };
  useEffect(() => { automaticReader.current = automatic => { void pairChromeTab(automatic); }; });

  // The extension's own Forget reaches Relay only while Relay waits for a page request; this forgets on Relay's side.
  const forgetBrowsers = async () => {
    setForgetConfirm(false); onError("");
    try {
      const result = await request<{ chromeBrowserPaired?: boolean }>({ action: "chromeForget" });
      if (mounted.current) setChromeBrowserPaired(result.chromeBrowserPaired === true);
    } catch (error) { onError(error instanceof Error ? error.message : "Could not forget paired browsers."); }
  };

  const copyPairingCode = async () => {
    if (!chromePair) return;
    try { await navigator.clipboard.writeText(chromePair.code); setCodeCopied(true); }
    catch { onError("Could not copy the code. Select it and copy it manually."); }
  };

  const choose = async (source: Source) => {
    if (picker !== "snapshot" && picker !== "live" || pending || pickerOperation.current) return;
    // Focus can arrive before React renders pending and removes its listener.
    const operation = Symbol();
    pickerOperation.current = operation;
    const mode = picker, ticket = revision.current;
    const fresh = () => mounted.current && revision.current === ticket;
    let owned: NonNullable<typeof session.current> | null = null;
    setPending(true);
    try {
      await request({ action: "select", sourceId: source.id });
      if (!fresh()) return;
      const media = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 4 }, audio: false });
      if (!fresh()) { media.getTracks().forEach(track => track.stop()); return; }
      const video = document.createElement("video"); video.muted = true; video.srcObject = media;
      const active: SharedSession = { kind: "native", stream: media, video, controller: new AbortController(), botId };
      owned = active;
      session.current = active;
      // A source can disappear or be minimized before the first frame arrives.
      await waitForScreenFrame(video, media, active.controller.signal);
      if (!fresh()) return;
      const image = frame(video);
      if (mode === "snapshot") {
        // Stop capture before uploading: the attached image remains local until Send.
        await stop();
        if (!mounted.current || revision.current !== ticket + 1) return;
        const bytes = Uint8Array.from(atob(image.split(",")[1]), char => char.charCodeAt(0));
        await onSnapshot(new File([bytes], `screen-${Date.now()}.jpg`, { type: "image/jpeg" }));
        return;
      }
      const conversationId = await ensureConversation();
      if (!fresh()) return;
      const started = await request<{ id: string }>({ action: "start", conversationId, botId, source: source.name });
      if (!fresh()) { await request({ action: "stop", id: started.id }); return; }
      active.id = started.id; active.conversationId = conversationId; active.sourceId = source.id;
      media.getVideoTracks().forEach(track => track.addEventListener("ended", () => {
        if (session.current !== active) return;
        void stop();
        onError("The shared window stopped supplying images. Restore it from the taskbar, then choose Add source > Share screen again. Keep the window restored; it can stay behind this app.");
      }, { once: true }));
      let refreshing = false, requestedFrame: string | undefined, pausing: Promise<void> | undefined;
      const showPaused = () => {
        active.paused = true;
        controlChange.current = { revision: controlChange.current.revision + 1, pending: false };
        setSharing(source.name); setPicker(null); setPaused(true); setPreview("");
        setControl(false); setInputApproval("each_action"); setControlPending(false);
      };
      const pauseSource = (reason?: "track_muted" | "capture_timeout" | "capture_unavailable") => {
        active.pauseRequested = false;
        showPaused();
        pausing ??= request({ action: "pause", id: active.id, conversationId, botId, ...(reason ? { reason } : {}) }).then(() => {}).finally(() => { pausing = undefined; });
        return pausing;
      };
      const refresh = async () => {
        if (!fresh() || session.current !== active || refreshing) return;
        refreshing = true; clearTimeout(active.timer);
        const requestId = requestedFrame; requestedFrame = undefined;
        let periodicFallback = false;
        try {
          if (active.paused || active.pauseRequested || media.getVideoTracks().some(track => track.muted)) await pauseSource();
          const availability = await request<{ available: boolean; frameGeneration: number }>({ action: "availability", id: active.id, conversationId, botId });
          if (!fresh()) return;
          if (!availability.available) throw new ScreenFrameUnavailableError();
          // Request a frame from the selected track, independent of detached
          // video painting and Chromium's suppression of unchanged captures.
          const bitmap = await captureScreenFrame(video, media, active.controller.signal);
          let data: string;
          try {
            if (!fresh()) return;
            if (active.pauseRequested) throw new ScreenFrameUnavailableError();
            data = frame(video, bitmap);
          } finally { bitmap?.close(); }
          const controlTicket = controlChange.current.revision;
          const controlWasPending = controlChange.current.pending;
          const status = await request<ControlStatus & { paused?: boolean }>({ action: "frame", id: active.id, conversationId, botId, data, frameGeneration: availability.frameGeneration, ...(requestId ? { requestId } : {}) });
          if (fresh() && status.paused) { showPaused(); return; }
          if (fresh() && !active.pauseRequested && !controlWasPending && !controlChange.current.pending && controlChange.current.revision === controlTicket) {
            setControl(status.controlEnabled);
            setInputApproval(status.controlEnabled && status.inputApproval === "session" ? "session" : "each_action");
            setTerminal(terminalKind(status));
          }
          if (fresh() && !active.pauseRequested) { active.paused = false; setPaused(false); setSharing(source.name); setPicker(null); setPreview(data); }
        } catch (error) {
          // A missed on-demand frame must not tag cached pixels or tear down a
          // live share. Regular uploads can still satisfy the server's fallback.
          if (fresh() && (error instanceof ScreenFrameUnavailableError || error instanceof NextScreenFrameTimeoutError && (!requestId || active.paused))) {
            try { await pauseSource(error instanceof NextScreenFrameTimeoutError ? "capture_timeout" : "capture_unavailable"); }
            catch (pauseError) { if (fresh()) { await stop(); onError(pauseError instanceof Error ? pauseError.message : "Screen sharing ended."); } }
          }
          else if (requestId && error instanceof NextScreenFrameTimeoutError) periodicFallback = true;
          else if (fresh()) { await stop(); onError(error instanceof Error ? error.message : "Screen sharing ended."); }
        }
        finally {
          refreshing = false;
          if (fresh() && session.current === active) active.timer = setTimeout(() => void refresh(), requestedFrame || periodicFallback || active.pauseRequested ? 0 : 3000);
        }
      };
      active.requestFrame = requestId => { requestedFrame = requestId; clearTimeout(active.timer); void refresh(); };
      media.getVideoTracks().forEach(track => track.addEventListener("mute", () => {
        if (!fresh() || session.current !== active) return;
        active.pauseRequested = true; showPaused(); clearTimeout(active.timer); void refresh();
        // Revoke immediately, even while acquisition/upload is pending. Frame
        // generations keep those older uploads from undoing this pause.
        void pauseSource("track_muted").catch(error => { if (fresh()) { void stop(); onError(error instanceof Error ? error.message : "Screen sharing ended."); } });
      }));
      await refresh();
    } catch (error) { if (fresh()) { await stop(); onError(error instanceof Error ? error.message : "Screen sharing was cancelled."); } }
    finally {
      if (!fresh() && owned) {
        // A cancelled selection may finish after a replacement capture starts.
        // Dispose only its own media/server share, never the newer session.
        if (session.current === owned) session.current = null;
        owned.controller.abort(); clearTimeout(owned.timer);
        owned.stream?.getTracks().forEach(track => track.stop()); if (owned.video) owned.video.srcObject = null;
        if (owned.id) await request({ action: "stop", id: owned.id }).catch(() => {});
      }
      if (pickerOperation.current === operation) pickerOperation.current = null;
      if (fresh()) setPending(false);
    }
  };

  const changeControl = async (enabled: boolean, nextInputApproval: InputApproval = "each_action") => {
    const active = session.current;
    // Stopping control stays possible during a pause, which may keep a Chrome tab's grant; enabling waits for an image.
    if (!active?.id || active.paused && enabled || controlChange.current.pending) return;
    controlChange.current = { revision: controlChange.current.revision + 1, pending: true };
    const controlTicket = controlChange.current.revision;
    setControlPending(true); onError("");
    try {
      const status = await request<ControlStatus>({ action: "control", id: active.id, conversationId: active.conversationId, botId, enabled, ...(enabled ? { inputApproval: nextInputApproval } : {}) });
      if (session.current === active && controlChange.current.revision === controlTicket) {
        setControl(status.controlEnabled);
        setInputApproval(status.controlEnabled && status.inputApproval === "session" ? "session" : "each_action");
        setTerminal(terminalKind(status));
      }
    } catch (error) {
      // A lost response does not establish whether the server changed its grant.
      // Keep the last acknowledged state until a later frame reports the truth.
      if (session.current === active && controlChange.current.revision === controlTicket) onError(error instanceof Error ? error.message : "Could not confirm control access.");
    }
    finally { if (session.current === active && controlChange.current.revision === controlTicket) { controlChange.current.pending = false; setControlPending(false); } }
  };

  const query = filter.trim().toLowerCase();
  const visibleSources = sources.filter(source => source.name.toLowerCase().includes(query));
  const visibleRestorable = restorable.filter(item => (item.application + " " + item.name).toLowerCase().includes(query));
  const chromeSharing = session.current?.kind === "chrome";
  const offersControl = chromeSharing || canControlWindow && session.current?.sourceId?.startsWith("window:");
  const pickerTitle = chromePair ? "Pair Chrome browser" : picker === "chrome" ? "Chrome browser" : picker === "snapshot" ? "Take a screenshot" : "Share a window or monitor";
  const pairingInstructions = chromePair && <>
    <ol>
      <li><a href="/api/chrome-extension" download>Download extension</a> and unzip it.</li>
      <li>Open <code>chrome://extensions</code>, enable <strong>Developer mode</strong>, choose <strong>Load unpacked</strong>, and select the unzipped extension folder.</li>
      <li>Open the Relay extension, enter this code, and choose <strong>Pair browser</strong>. You can do this on any Chrome tab, including <code>chrome://extensions</code>.</li>
      <li>After pairing, open a website and ask about it in Relay. The active tab connects automatically; you do not need to open the extension for each page.</li>
    </ol>
    <div className="rs-chrome-pair-code"><code ref={pairingCode} tabIndex={0} aria-label="Chrome pairing code">{chromePair.code}</code><button type="button" aria-label="Copy pairing code" onClick={() => void copyPairingCode()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3" /></svg></button></div>
  </>;

  const sourceType = chromeSharing ? "Chrome tab" : session.current?.sourceId?.startsWith("screen:") ? "Monitor" : "Window";
  const access = !control ? "Read-only" : inputApproval === "session"
    ? terminal ? "Control · terminal restrictions" : "Control · session"
    : "Control · ask before input";

  return <>
    {sourceTarget && createPortal(<SourceMenu open={open} onAttach={onAttach} images={imagesOnly} disabled={disabled}
      busy={snapshotDisabled} pending={pending || automaticPending} sharing={Boolean(sharing)} paired={chromeBrowserPaired}
      imageSupport={modelSupportsImages} onChooseModel={onChooseModel} />, sourceTarget)}
    <div className="rs-screen-actions">
      {automaticPending && <div className="rs-screen-context" role="status">
        <span>Connecting to the active tab in Chrome…</span>
        <button type="button" onClick={() => void stop()}>Cancel tab connection</button>
      </div>}
      {sharing && <div className="rs-screen-live" data-paused={paused}>
        <div className="rs-screen-context" role="status">
          <span className="rs-screen-dot" />
          <span>
            <strong>{paused ? "Paused · " : ""}{sourceType} · {sharing}</strong>
            <small>{botName} · {access}</small>
          </span>
        </div>
        <div className="rs-screen-controls" role="group" aria-label="Shared screen actions">
          <SourcePopover className="rs-screen-options" label="Sharing details" trigger="Details">
            <section className="rs-sharing-details" tabIndex={-1} aria-label="Sharing details">
              <strong>{sourceType} · {sharing}</strong>
              <p>{botName} · {model?.model}</p>
              {paused ? <p>{chromeSharing
                ? control ? "Keep the tab open. Control stays allowed for up to 30 seconds. Input waits for a new image."
                  : "Keep the tab open to resume. Enable control again if needed."
                : "Restore the shared window within 5 minutes to resume. Enable control again if needed."}</p>
                : preview && <img className="rs-screen-preview" src={preview} alt="Current shared screen preview" />}
              <p>{control ? inputApproval === "session"
                ? "Scrolling, clicks, typing and keys are allowed until you stop control."
                : "Scrolling allowed. Clicks, typing and keys need approval."
                : "Read-only. Images sent to your model provider remain in chat history."}</p>
              {offersControl && !control && <>
                <p>Allow scrolling until you stop control. Clicks, typing and keys ask by default.</p>
                <button type="button" data-keep-open disabled={controlPending || paused && !control} onClick={() => void changeControl(true)}>
                  {controlPending ? "Preparing…" : chromeSharing ? "Allow tab control" : "Allow window control"}
                </button>
              </>}
              {offersControl && control && <div className="rs-screen-permission">
                <label><input type="checkbox" checked={inputApproval === "session"} disabled={controlPending || paused}
                  onChange={event => void changeControl(true, event.target.checked ? "session" : "each_action")} />
                  <span>Allow clicks, typing and keys without asking</span></label>
                <small>Only this {chromeSharing ? "tab" : "window"}, until you stop control.</small>
                {terminal && <small role="note">{terminal === "shell" ? "This window is a terminal: typing and Enter can run commands, so they still ask each time." : "This window can show a terminal panel: Enter can run a command there, so it still asks each time."}</small>}
              </div>}
              <button type="button">Close details</button>
            </section>
          </SourcePopover>
          {offersControl && control && <button type="button" disabled={controlPending} onClick={() => void changeControl(false)}>Stop control</button>}
          <button type="button" className="rs-stop-sharing" onClick={() => void stop()}>Stop sharing</button>
        </div>
      </div>}
      {chromePairedConfirmed(justPaired, Boolean(sharing), automaticPending)
        && <span className="rs-screen-paired" role="status">{CHROME_PAIRED_CONFIRMATION}</span>}
      {extensionOutdated && <span role="alert">{chromeExtensionOutdatedBanner(extensionOutdated.expected, extensionOutdated.running)}
        {" "}<a href="/api/chrome-extension" download>Download extension</a></span>}
    </div>
    {picker && <div className="rs-screen-overlay"><section className="rs-screen-picker" role="dialog" aria-modal="true" aria-label={pickerTitle} onKeyDown={event => {
      if (event.key === "Escape") void closePicker();
      if (event.key === "Tab") {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), a[href], summary, [tabindex='0']")).filter(node => node.getClientRects().length > 0);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <header><h2>{pickerTitle}</h2><button type="button" className="rs-screen-close" autoFocus={picker === "chrome" && !chromePair} aria-label="Cancel screen selection" onClick={() => void closePicker()}>×</button></header>
      {chromePair ? <div className="rs-chrome-pairing">
        <p className="rs-screen-note">Pair this Chrome browser once. Your page and sign-in stay in Chrome. When you ask about a page, Relay connects its active tab and shows the preview here.</p>
        {chromePair.remembered && <p>A browser is already paired. Use this code only to pair another browser; your existing pairing still works.</p>}
        {pairingInstructions}
        <p className="rs-screen-note" role="status">{codeCopied ? "Code copied. " : ""}Waiting for browser pairing. Code expires at {new Date(chromePair.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>
        <p className="rs-screen-note">Pairing does not read a page. Page requests start read-only; allow control separately in Relay. Images sent to your model provider remain in chat history.</p>
        <button type="button" onClick={() => void closePicker()}>Cancel pairing</button>
      </div> : picker === "chrome" ? <div className="rs-chrome-option">
        {pending ? <p role="status">Checking Chrome browser pairing…</p> : sourceError ? <><p className="rs-screen-note" role="alert">{sourceError}</p><button type="button" onClick={() => void open("chrome")}>Refresh Chrome status</button></> : !canShareChrome ? <p className="rs-screen-note" role="status">Chrome browser pairing requires the updated desktop application. Open Relay or Fixer on your computer to pair the browser.</p> : <>
        <strong role="status">{chromeBrowserPaired ? "Chrome paired · no tab shared" : "Chrome is not paired"}</strong>
        <p className="rs-screen-note">{chromeBrowserPaired
          ? "Ask about a page in chat. Chrome connects its active tab when automatic reading is enabled in the extension."
          : "Pair your browser once to let Relay read the active tab when you ask."}</p>
        <button type="button" autoFocus disabled={pending} onClick={() => void pairChromeTab()}>{chromeBrowserPaired ? "Pair another browser" : "Pair Chrome browser"}</button>
        {chromeBrowserPaired && (forgetConfirm
          ? <p className="rs-screen-note" role="group" aria-label="Forget paired browsers">Forget every Chrome browser paired with Relay? Each must be paired again with a new code. <button type="button" disabled={pending} onClick={() => void forgetBrowsers()}>Forget</button> <button type="button" onClick={() => setForgetConfirm(false)}>Keep</button></p>
          : <button type="button" disabled={pending} onClick={() => setForgetConfirm(true)}>Forget paired browsers</button>)}
        <p className="rs-screen-note">Pairing does not read a page or allow control. Page requests start read-only and require an image-capable model. Images sent to your model provider remain in chat history.</p>
        </>}
        {modelSupportsImages === false && <p className="rs-screen-note">This model cannot read images. Pairing is available, but choose a vision model before asking about a page. {onChooseModel && <button type="button" onClick={chooseModelFromPicker}>Choose a vision model</button>}</p>}
      </div> : <>
      {picker === "live" && <p className="rs-screen-note">For Chrome pages, use <button type="button" disabled={pending} onClick={() => void open("chrome")}>Chrome</button>.</p>}
      <p className="rs-screen-note">{picker === "snapshot" ? "Preview the image before sending it." : `The selected bot receives still images when it checks your screen.${canControlWindow ? " Enabling window control allows scrolling for this sharing session. Clicks, typing and keys ask by default; you can allow them for the session." : " Native window and monitor sharing is read-only on this platform."}`} Images sent to your model provider remain in chat history. Use a model that supports images.</p>
      <p className="rs-screen-note">{monitorExcludesApp ? "When sharing a monitor, this chat window is excluded so the content behind it remains visible." : "A monitor includes everything visible on it. Move this app aside to show the content you need."}</p>
      <input autoFocus aria-label="Find a window" placeholder="Find a window or monitor…" value={filter} onChange={event => setFilter(event.target.value)} />
      <button type="button" disabled={pending} onClick={() => void refreshSources()}>Refresh windows</button>
      {sourceError && <p className="rs-screen-note" role="alert">{sourceError}</p>}
      <p className="rs-screen-note">{systemPicker ? "Your desktop asks which screen or window to share in its own dialog. Choose there, then select it below. Refresh windows opens that dialog again." : "Missing a window? Restore it from the taskbar, then refresh. Browsers may appear under the page title. Protected windows may be excluded from sharing."}</p>
      <p className="rs-screen-note">Keep the shared window restored. You can switch back to this app; minimizing the shared window may interrupt its images.</p>
      <div className="rs-screen-sources">{pending ? <p role="status">Preparing screen sharing…</p> : visibleSources.map(source => <button key={source.id} type="button" onClick={() => void choose(source)}><span>{systemPicker ? "Screen or window" : source.id.startsWith("screen:") ? "Monitor" : "Window"}</span>{source.name}</button>)}{!pending && !visibleSources.length && !visibleRestorable.length && <p>{query ? "No matching windows or monitors." : systemPicker ? "Nothing was chosen in the system dialog. Choose Refresh windows to open it again." : "No windows are available. Restore the window and try again."}</p>}</div>
      {!pending && visibleRestorable.length > 0 && <section className="rs-screen-sources" aria-label="Minimized windows"><h3 className="rs-screen-note">Minimized windows</h3><p className="rs-screen-note">These windows were minimized when the list was refreshed. Restore one, or refresh if it is already open. Then select it above to share.</p>{visibleRestorable.map(item => <button key={item.token} type="button" onClick={() => void restoreWindow(item.token)}><span>Restore {item.application}</span>{item.name}</button>)}</section>}
      </>}
    </section></div>}
  </>;
});
