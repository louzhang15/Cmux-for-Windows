// Runs on the sound thread. Passes the microphone on to the page, 512 samples at a time (32 ms at 16 kHz).
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(512);
    this.at = 0;
  }
  process(inputs) {
    for (const sample of inputs[0][0] || []) {
      this.block[this.at++] = sample;
      if (this.at < this.block.length) continue;
      this.port.postMessage(this.block.slice());
      this.at = 0;
    }
    return true;
  }
}
registerProcessor('capture', Capture);
