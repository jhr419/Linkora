// 20 ms stereo planar blocks at 48 kHz, suitable for Opus.
class StereoCollector extends AudioWorkletProcessor {
  constructor() {
    super()
    this.index = 0
    this.buffer = new Float32Array(1920)
  }
  process(inputs) {
    const left = inputs[0]?.[0],
      right = inputs[0]?.[1] || left
    if (left)
      for (let i = 0; i < left.length; i++) {
        this.buffer[this.index] = left[i]
        this.buffer[this.index + 960] = right[i]
        if (++this.index === 960) {
          this.port.postMessage(this.buffer, [this.buffer.buffer])
          this.index = 0
          this.buffer = new Float32Array(1920)
        }
      }
    return true
  }
}
registerProcessor('lk-stereo', StereoCollector)
