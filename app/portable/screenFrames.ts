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
      if (Date.now() >= deadline) return finish(new Error("No screen image arrived. Restore the selected window and try again."));
      timer = setTimeout(check, 50);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    void video.play().catch(error => finish(error instanceof Error ? error : new Error("Could not start screen sharing.")));
    check();
  });
}
