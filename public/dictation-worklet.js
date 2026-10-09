/**
 * The microphone, collected off the main thread. An AudioWorklet rather than the deprecated ScriptProcessorNode
 * because a dropped buffer here is a dropped word later: the audio thread keeps its deadline whatever the React tree
 * is doing, and dictation happens while the page is busy rendering the chat it is being dictated into.
 *
 * It is a file in public/ rather than a Blob URL because the app's content security policy allows scripts from its own
 * origin and nothing else (lib/httpPerimeter.ts), and a worklet module is a script.
 *
 * Frames arrive 128 samples at a time, which at 16 kHz is a message every eight milliseconds; they are gathered into
 * blocks of 2048 (an eighth of a second) before crossing to the main thread.
 */
const BLOCK = 2048;

class DictationCollector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.filled = 0;
    this.port.onmessage = event => { if (event.data === "flush") this.flush(); };
  }

  flush() {
    if (!this.filled) return;
    // Transferred rather than copied: the main thread owns it from here.
    const block = this.block.slice(0, this.filled).buffer;
    this.port.postMessage(block, [block]);
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let at = 0; at < channel.length; at += 1) {
      this.block[this.filled++] = channel[at];
      if (this.filled === BLOCK) this.flush();
    }
    return true;
  }
}

registerProcessor("dictation-collector", DictationCollector);
