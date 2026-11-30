import { isPortableFixer, portableStatus } from "./portableFixer";
import { getConversation } from "../storage/db";
import { sameOriginJson } from "../security/http";
import { modelContext } from "../models/modelContext";
import { resolveEndpoint, contextLimit } from "../models/provider";
import { chromeTabBridge, chromeScope, beginChromePair, cancelChromePair, chromePairStatus, assertChromePair } from "./chromeTab";
import { completeChromeRead } from "./chromeAuto";
import { screenControlStatus, windowControlSupported, screenPicker, startSharedScreen, stopSharedScreen, pauseSharedScreen, sharedScreenAvailability, sharedScreenFrameGeneration, updateSharedScreen, setScreenControl, hasSharedScreen } from "./sharedScreen";

const headers = { "cache-control": "no-store" };
export async function screenRequest(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Screen sharing requires the app session." }, { status: 403, headers });
  try {
    const reader = request.body?.getReader();
    if (!reader) throw new Error("Missing screen request.");
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 2_010_000) throw new Error("Screen frame is too large."); chunks.push(part.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body?.action === "stop") { stopSharedScreen(typeof body.id === "string" ? body.id : undefined); return Response.json({ stopped: true }, { headers }); }
    const config = isPortableFixer() ? portableStatus() : null;
    if (config && !config.configured) throw new Error("Unlock and configure Fixer first.");
    // Pairing a browser grants no page read. Its status needs neither a chosen
    // provider/model nor native window enumeration; actual reads keep their guards.
    if (body?.action === "chromeCapabilities") {
      const bridge = chromeTabBridge();
      return Response.json({ chromeTabSupported: Boolean(bridge), chromeBrowserPaired: bridge?.hasRemembered?.() === true,
        chromeExtension: bridge?.extension?.() ?? null }, { headers });
    }
    if (body?.action === "capabilities") {
      const endpoint = resolveEndpoint(config ? "portable" : typeof body.endpoint === "string" ? body.endpoint : undefined);
      const model = config?.connection.model || (typeof body.model === "string" ? body.model : endpoint.model);
      if (!model) throw new Error("Choose a model before sharing the screen.");
      const facts = await modelContext(endpoint, model, contextLimit(endpoint), AbortSignal.timeout(8000));
      return Response.json({ supportsImages: facts.supportsImages ?? null, windowControlSupported: windowControlSupported(), chromeTabSupported: Boolean(chromeTabBridge()), chromeBrowserPaired: chromeTabBridge()?.hasRemembered?.() === true, chromeExtension: chromeTabBridge()?.extension?.() ?? null, monitorExcludesApp: screenPicker()?.monitorExcludesApp === true, systemPicker: screenPicker()?.systemPicker === true }, { headers });
    }
    const picker = screenPicker();
    if (!picker) throw new Error("Screen sharing requires the updated desktop application.");
    if (body?.action === "sources") {
      const sources = await picker.sources();
      return Response.json({ sources, restorableWindows: picker.restorableWindows?.() ?? [] }, { headers });
    }
    if (body?.action === "restoreWindow" && typeof body.token === "string") {
      if (!picker.restore) throw new Error("Restoring minimized windows is unavailable on this platform.");
      await picker.restore(body.token);
      return Response.json({ restored: true }, { headers });
    }
    if (body?.action === "select" && typeof body.sourceId === "string") { await picker.select(body.sourceId); return Response.json({ selected: true }, { headers }); }
    if (body?.action === "chromeForget") {
      // The extension's own Forget reaches Relay only while Relay waits for a page request, so Relay forgets on its own.
      const bridge = chromeTabBridge();
      if (!bridge?.forgetBrowsers) throw new Error("Forgetting paired browsers requires the updated desktop application.");
      if (picker.target?.()?.id.startsWith("chrome:")) stopSharedScreen();
      return Response.json({ forgotten: bridge.forgetBrowsers(), chromeBrowserPaired: bridge.hasRemembered?.() === true }, { headers });
    }
    const conversation = typeof body?.conversationId === "string" && getConversation(body.conversationId);
    const botId = typeof body.botId === "string" ? body.botId : config?.bot.id;
    if (!conversation || !botId || conversation.bot_id !== botId || (config && botId !== config.bot.id)) throw new Error("Choose a chat belonging to the selected bot before sharing.");
    if (body.action === "chromeAutoResult") return Response.json({ accepted: completeChromeRead(body.requestId, conversation.id, botId, body.id, body.reason, body.code) }, { headers });
    if (["chromePair", "chromeStatus", "chromeCancel"].includes(body.action)) {
      const scope = chromeScope(body.pairingId, conversation.id, botId);
      if (body.action === "chromePair") {
        if (body.automatic !== undefined && typeof body.automatic !== "boolean") throw new Error("Choose a valid Chrome connection mode.");
        if (body.browserOnly !== undefined && typeof body.browserOnly !== "boolean" || body.automatic === true && body.browserOnly === true) throw new Error("Choose a valid Chrome pairing mode.");
        return Response.json(await beginChromePair(scope, () => {
          if (body.automatic && picker.active()) throw new Error("Another screen is already shared. No source was replaced.");
          stopSharedScreen();
        }, body.automatic === true, body.browserOnly === true), { headers });
      }
      if (body.action === "chromeCancel") { cancelChromePair(scope); return Response.json({ canceled: true }, { headers }); }
      return Response.json(chromePairStatus(scope), { headers });
    }
    if (body.action === "start" && typeof body.source === "string") {
      if (picker.target?.()?.id.startsWith("chrome:")) assertChromePair(chromeScope(body.pairingId, conversation.id, botId));
      return Response.json({ id: startSharedScreen(conversation.id, picker.target?.()?.name ?? body.source, botId) }, { headers });
    }
    if (body.action === "chromeCapture" && typeof body.id === "string") {
      const bridge = chromeTabBridge(), target = picker.target?.();
      const generation = sharedScreenFrameGeneration(body.id, conversation.id, botId);
      if (!bridge || !target?.id.startsWith("chrome:") || !bridge.active()) throw new Error("The Chrome tab disconnected. Browser pairing is saved; a new page request in Relay can connect the active tab.");
      const status = await sharedScreenAvailability(body.id, conversation.id, botId);
      if (!status.available) return Response.json({ updated: false, paused: true, ...screenControlStatus(conversation.id, botId) }, { headers });
      let frame;
      try { frame = await bridge.capture(AbortSignal.any([request.signal, AbortSignal.timeout(11_000)])); }
      catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        if ((code === "chrome_frame_changed" || code === "chrome_read_unavailable") &&
          bridge.active() && picker.target?.()?.id === target.id) {
          // Do not turn a canceled/slow image read into a tab disconnection.
          // The scoped lookup still rejects a stopped/replaced share. A gap in
          // frame delivery clears stale images and input with a bounded pause.
          sharedScreenFrameGeneration(body.id, conversation.id, botId);
          if (code === "chrome_read_unavailable") {
            const tooLarge = error && typeof error === "object" && "reason" in error && error.reason === "image_too_large";
            pauseSharedScreen(body.id, conversation.id, botId, tooLarge ? "chrome_image_too_large" : "chrome_read_unavailable");
            return Response.json({ updated: false, paused: true, ...screenControlStatus(conversation.id, botId) }, { headers });
          }
          return Response.json({ updated: false, retrying: true, paused: !hasSharedScreen(conversation.id, botId), ...screenControlStatus(conversation.id, botId) }, { headers });
        }
        throw error;
      }
      if (picker.target?.()?.id !== target.id) throw new Error("Chrome tab sharing changed during capture.");
      if (sharedScreenFrameGeneration(body.id, conversation.id, botId) !== generation) {
        return Response.json({ updated: false, paused: true, ...screenControlStatus(conversation.id, botId) }, { headers });
      }
      if (frame.target?.sourceId !== target.id || typeof frame.target.binding !== "string" || !frame.target.binding) throw new Error("Chrome frame binding is unavailable. Update the extension and connect again.");
      updateSharedScreen(body.id, conversation.id, frame.data, botId, typeof body.requestId === "string" && body.requestId.length <= 64 ? body.requestId : undefined, { relayTransport: "chrome", binding: frame.target });
      return Response.json({ data: frame.data, updated: true, ...screenControlStatus(conversation.id, botId) }, { headers });
    }
    if (body.action === "pause" && typeof body.id === "string") {
      pauseSharedScreen(body.id, conversation.id, botId, typeof body.reason === "string" ? body.reason : undefined);
      return Response.json({ paused: true, ...screenControlStatus(conversation.id, botId) }, { headers });
    }
    if (body.action === "availability" && typeof body.id === "string") {
      return Response.json(await sharedScreenAvailability(body.id, conversation.id, botId), { headers });
    }
    if (body.action === "frame" && typeof body.id === "string") {
      if (picker.target?.()?.id.startsWith("chrome:")) throw new Error("Chrome frames must come from the paired tab capture.");
      if (body.frameGeneration !== undefined && (!Number.isSafeInteger(body.frameGeneration) || body.frameGeneration < 0)) throw new Error("Invalid screen frame generation.");
      const generation = sharedScreenFrameGeneration(body.id, conversation.id, botId);
      const staleFrame = () => Response.json({ updated: false, paused: true, ...screenControlStatus(conversation.id, botId) }, { headers });
      if (body.frameGeneration !== undefined && body.frameGeneration !== generation) return staleFrame();
      const status = await sharedScreenAvailability(body.id, conversation.id, botId);
      // A pause can happen while native availability is being checked. Even old
      // clients without a capture generation must not publish across that gap.
      if (!status.available || status.frameGeneration !== generation || sharedScreenFrameGeneration(body.id, conversation.id, botId) !== generation) return staleFrame();
      updateSharedScreen(body.id, conversation.id, body.data, botId, typeof body.requestId === "string" && body.requestId.length <= 64 ? body.requestId : undefined);
      return Response.json({ updated: true, ...screenControlStatus(conversation.id, botId) }, { headers });
    }
    if (body.action === "control" && typeof body.id === "string" && typeof body.enabled === "boolean") {
      if (body.inputApproval !== undefined && body.inputApproval !== "each_action" && body.inputApproval !== "session") throw new Error("Choose per-action or session approval for window input.");
      await setScreenControl(body.id, conversation.id, botId, body.enabled, body.inputApproval);
      return Response.json({ enabled: body.enabled, ...screenControlStatus(conversation.id, botId) }, { headers });
    }
    throw new Error("Unknown screen action.");
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Screen sharing failed." }, { status: 400, headers }); }
}
