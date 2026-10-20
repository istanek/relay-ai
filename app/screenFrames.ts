/** The selected source is still live, but temporarily cannot supply usable pixels. */
export class ScreenFrameUnavailableError extends Error {
  constructor(message = "The shared window is not supplying a new image.") { super(message); this.name = "ScreenFrameUnavailableError"; }
}

/** A native capture track may initially be muted even after video.play resolves. */
export function waitForScreenFrame(video: HTMLVideoElement, stream: MediaStream, signal: AbortSignal, timeout = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;
    let timer: ReturnType<typeof setTimeout>, finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true; clearTimeout(timer); signal.removeEventListener("abort", abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => finish(new Error("Screen sharing stopped."));
    const check = () => {
      if (finished) return;
      if (signal.aborted) return abort();
      const tracks = stream.getVideoTracks();
      if (!tracks.length || tracks.some(track => track.readyState === "ended")) return finish(new Error("The shared window was closed."));
      if (tracks.every(track => !track.muted) && video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) return finish();
      if (Date.now() >= deadline) return finish(new ScreenFrameUnavailableError("No screen image arrived. Restore the selected window and try again."));
      timer = setTimeout(check, Math.min(50, Math.max(0, deadline - Date.now())));
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    void video.play().catch(error => finish(error instanceof Error ? error : new Error("Could not start screen sharing.")));
    check();
  });
}

/** A live source can miss an on-demand frame without ending its regular stream. */
export class NextScreenFrameTimeoutError extends Error {
  constructor() { super("No new screen frame arrived after the action."); this.name = "NextScreenFrameTimeoutError"; }
}

/** Wait for decoded video after an on-demand request, not the previously painted frame. */
export async function waitForNextScreenFrame(video: HTMLVideoElement, stream: MediaStream, signal: AbortSignal, timeout = 4000): Promise<void> {
  const deadline = Date.now() + timeout;
  await waitForScreenFrame(video, stream, signal, timeout);
  return new Promise((resolve, reject) => {
    let callback: number | undefined, timer: ReturnType<typeof setTimeout>, finished = false;
    const startedTime = video.currentTime;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true; clearTimeout(timer); signal.removeEventListener("abort", abort);
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      if (error) reject(error); else resolve();
    };
    const abort = () => finish(new Error("Screen sharing stopped."));
    const check = () => {
      if (finished) return;
      if (signal.aborted) return abort();
      const tracks = stream.getVideoTracks();
      if (!tracks.length || tracks.some(track => track.readyState === "ended")) return finish(new Error("The shared window was closed."));
      const available = tracks.every(track => !track.muted) && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
      if (available && callback === undefined && video.currentTime > startedTime) return finish();
      if (Date.now() >= deadline) {
        if (!available) return finish(new ScreenFrameUnavailableError());
        return finish(new NextScreenFrameTimeoutError());
      }
      timer = setTimeout(check, Math.min(50, Math.max(0, deadline - Date.now())));
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    if (typeof video.requestVideoFrameCallback === "function") callback = video.requestVideoFrameCallback(() => {
      if (finished) return;
      if (signal.aborted) return abort();
      const tracks = stream.getVideoTracks();
      if (!tracks.length || tracks.some(track => track.readyState === "ended")) return finish(new Error("The shared window was closed."));
      if (tracks.some(track => track.muted) || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return finish(new ScreenFrameUnavailableError());
      finish();
    });
    check();
  });
}

type TrackImageCapture = { grabFrame(): Promise<ImageBitmap> };
type TrackImageCaptureConstructor = { new (track: MediaStreamTrack): TrackImageCapture; prototype?: Partial<TrackImageCapture> };

/** Obtain a one-shot bitmap from the selected live track, even when its pixels are static.
 * The caller draws and closes the returned bitmap. Null means only that ImageCapture
 * is unsupported and a strict fresh decoded-video wait completed instead.
 */
export async function captureScreenFrame(video: HTMLVideoElement, stream: MediaStream, signal: AbortSignal, timeout = 4000): Promise<ImageBitmap | null> {
  const track = stream.getVideoTracks()[0];
  const stateError = (): Error | undefined => {
    if (signal.aborted) return new Error("Screen sharing stopped.");
    if (!track || stream.getVideoTracks()[0] !== track || track.readyState === "ended") return new Error("The shared window was closed or changed.");
    if (track.muted) return new ScreenFrameUnavailableError();
  };
  const initialError = stateError();
  if (initialError) throw initialError;
  const ImageCapture = (globalThis as unknown as { ImageCapture?: TrackImageCaptureConstructor }).ImageCapture;
  if (typeof ImageCapture !== "function" || typeof ImageCapture.prototype?.grabFrame !== "function") {
    await waitForNextScreenFrame(video, stream, signal, timeout);
    const changed = stateError();
    if (changed) throw changed;
    return null;
  }
  return new Promise<ImageBitmap>((resolve, reject) => {
    const deadline = Date.now() + timeout;
    let timer: ReturnType<typeof setTimeout>, finished = false;
    const close = (bitmap?: ImageBitmap) => { try { bitmap?.close(); } catch { /* A canceled capture must not retain a native image. */ } };
    const finish = (error?: Error, bitmap?: ImageBitmap) => {
      if (finished) { close(bitmap); return; }
      finished = true; clearTimeout(timer); signal.removeEventListener("abort", abort);
      if (error) { close(bitmap); reject(error); }
      else resolve(bitmap!);
    };
    const abort = () => finish(new Error("Screen sharing stopped."));
    const check = () => {
      if (finished) return;
      const changed = stateError();
      if (changed) return finish(changed);
      if (Date.now() >= deadline) return finish(new NextScreenFrameTimeoutError());
      timer = setTimeout(check, Math.min(50, Math.max(0, deadline - Date.now())));
    };
    signal.addEventListener("abort", abort, { once: true });
    check();
    if (finished) return;
    try {
      void new ImageCapture(track).grabFrame().then(bitmap => {
        if (finished) { close(bitmap); return; }
        const changed = stateError();
        if (changed) return finish(changed, bitmap);
        if (Date.now() >= deadline) return finish(new NextScreenFrameTimeoutError(), bitmap);
        if (!(bitmap.width > 0 && bitmap.height > 0)) return finish(new ScreenFrameUnavailableError(), bitmap);
        finish(undefined, bitmap);
      }, () => finish(stateError() ?? new ScreenFrameUnavailableError("The shared window could not supply a fresh image.")));
    } catch {
      finish(stateError() ?? new ScreenFrameUnavailableError("The shared window could not supply a fresh image."));
    }
  });
}
