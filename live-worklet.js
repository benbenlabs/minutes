/* Mono capture tap. Playback uses a separate, unmodified destination path.
 * This worklet receives neither credentials nor transcript data. */
(function (scope) {
  "use strict";
  const phases = 64;
  const { sampleRate, AudioWorkletProcessor, registerProcessor } = scope;

  // Windowed sinc FIR with fractional delays. Compute once, including for
  // non-integer ratios such as 44.1 → 16 kHz. The ring holds <2 ms at 48 kHz.
  function filters(rate, taps) {
    const cutoff = 0.44 * Math.min(rate / sampleRate, 1);
    return Array.from({ length: phases + 1 }, (_, phase) => {
      const weights = new Float32Array(taps);
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - taps / 2 - phase / phases;
        const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / taps);
        weights[i] =
          window *
          (x === 0
            ? 2 * cutoff
            : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x));
        sum += weights[i];
      }
      return weights.map((value) => value / sum);
    });
  }

  class MinutesPCM extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.rate = options.processorOptions.rate;
      if (![16000, 24000].includes(this.rate)) throw new Error("rate");
      const taps = 20 * Math.ceil(sampleRate / this.rate);
      this.filter = filters(this.rate, taps);
      this.samples = new Float32Array(taps);
      this.index = this.phase = this.offset = this.pending = 0;
      this.running = true;
      this.frame = new DataView(new ArrayBuffer(this.rate / 5));
      this.port.onmessage = ({ data }) => {
        if (data === "stop") this.stop();
        else if (data === "ack" && this.pending > 0) this.pending--;
      };
    }

    stop() {
      this.running = false;
      this.samples.fill(0);
      new Uint8Array(this.frame.buffer).fill(0);
    }

    process(inputs) {
      if (!this.running) return false;
      const input = inputs[0]?.[0];
      if (!input) return true;
      const samples = this.samples;
      for (let i = 0; i < input.length; i++) {
        samples[this.index] = input[i];
        if (++this.index === samples.length) this.index = 0;
        this.phase += this.rate;
        while (this.phase >= sampleRate) {
          this.phase -= sampleRate;
          const weights =
            this.filter[Math.round((this.phase * phases) / this.rate)];
          let sample = 0;
          let pos = this.index;
          for (let j = 0; j < samples.length; j++) {
            if (--pos < 0) pos = samples.length - 1;
            sample += samples[pos] * weights[j];
          }
          const pcm = Math.max(
            -32768,
            Math.min(32767, Math.round(sample * 32768)),
          );
          this.frame.setInt16(this.offset, pcm, true);
          this.offset += 2;
          if (this.offset === this.frame.byteLength) {
            // No growing postMessage queue when the document thread stalls.
            if (this.pending >= 3) {
              this.stop();
              this.port.postMessage("backpressure");
              return false;
            }
            const { buffer } = this.frame;
            this.port.postMessage(buffer, [buffer]);
            this.pending++;
            this.frame = new DataView(new ArrayBuffer(this.rate / 5));
            this.offset = 0;
          }
        }
      }
      return true;
    }
  }
  registerProcessor("minutes-pcm", MinutesPCM);
})(/** @type {any} */ (globalThis));
