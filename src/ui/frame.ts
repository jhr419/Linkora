// On a software compositor, drawImage(VideoFrame) can retain hundreds of
// megabytes of cached RGBA surfaces. Keep one reusable buffer per live screen.
// Accelerated canvases stay on Chromium's native draw path.
export class ScreenPainter {
  private pixels?: ImageData
  private pending?: symbol
  private nativeOnly = false
  constructor(private canvas: HTMLCanvasElement) {}
  clear() {
    this.pending = undefined
    this.pixels = undefined
    this.nativeOnly = false
    this.canvas.width = 1
    this.canvas.height = 1
  }
  draw(frame: VideoFrame, software: boolean, presented: () => void) {
    if (this.pending) return
    const w = frame.displayWidth,
      h = frame.displayHeight
    if (!w || !h || w > 8192 || h > 8192 || w * h > 34000000) return
    const canvas = this.canvas
    const ctx = canvas.getContext('2d', {
      alpha: false,
      desynchronized: !software,
      willReadFrequently: software,
    })
    if (!ctx) return
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      this.pixels = undefined
    }
    const rect = frame.visibleRect
    if (
      software &&
      !this.nativeOnly &&
      rect?.width === w &&
      rect.height === h &&
      !('rotation' in frame && frame.rotation) &&
      !('flip' in frame && frame.flip)
    ) {
      try {
        const pixels = (this.pixels ??= ctx.createImageData(w, h))
        const token = (this.pending = Symbol())
        // copyTo takes a reference before returning. The caller may close the
        // VideoFrame immediately. A pause invalidates pending copies even if a
        // subsequent stream uses the same screen ID and dimensions.
        void frame.copyTo(pixels.data, { format: 'RGBA' }).then(
          () => {
            if (token !== this.pending) return
            this.pending = undefined
            ctx.putImageData(pixels, 0, 0)
            presented()
          },
          () => {
            if (token !== this.pending) return
            this.pending = undefined
            this.pixels = undefined
            this.nativeOnly = true
          },
        )
        return
      } catch {
        this.pending = undefined
        this.pixels = undefined
        this.nativeOnly = true
      }
    }
    ctx.drawImage(frame, 0, 0, w, h)
    presented()
  }
}
