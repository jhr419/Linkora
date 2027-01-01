import test from 'node:test'
import assert from 'node:assert/strict'
import { ScreenPainter } from '../src/ui/frame'
const ticks = async () => {
  await Promise.resolve()
  await Promise.resolve()
}
function sample() {
  const stats = { made: 0, native: 0, put: 0, shown: 0 }
  const frame = (copyTo: () => Promise<unknown> = async () => [], w = 4, h = 2) =>
    ({
      displayWidth: w,
      displayHeight: h,
      visibleRect: { width: w, height: h },
      copyTo,
    }) as unknown as VideoFrame
  const ctx = {
    drawImage() {
      stats.native++
    },
    createImageData(w: number, h: number) {
      stats.made++
      return { data: new Uint8ClampedArray(w * h * 4) }
    },
    putImageData() {
      stats.put++
    },
  }
  const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
  const painter = new ScreenPainter(canvas)
  const draw = (f: VideoFrame = frame(), sw = true) =>
    painter.draw(f, sw, () => {
      stats.shown++
    })
  return { stats, canvas, painter, draw, frame }
}
test('Software paint reuses one buffer per size, drops queued frames and prefers native drawing with a GPU', async () => {
  const { stats, draw, frame } = sample()
  draw()
  draw()
  await ticks()
  draw()
  await ticks()
  assert.deepEqual(stats, { made: 1, native: 0, put: 2, shown: 2 })
  draw(frame(undefined, 8, 4))
  await ticks()
  draw(frame(), false)
  draw(frame(undefined, 9500, 2000))
  assert.deepEqual(stats, { made: 2, native: 1, put: 3, shown: 4 })
})
test('Late copies from before a pause cannot replace current pixels or report a frame', async () => {
  const { stats, draw, frame, canvas, painter } = sample()
  let complete!: () => void
  draw(frame(() => new Promise<void>((resolve) => (complete = resolve))))
  painter.clear()
  assert.equal(canvas.width, 1)
  assert.equal(canvas.height, 1)
  draw()
  await ticks()
  complete()
  await ticks()
  assert.deepEqual(stats, { made: 2, native: 0, put: 1, shown: 1 })
})
test('An unsupported color conversion falls back to native painting', async () => {
  for (const reject of [
    () => {
      throw Error('sync')
    },
    async () => {
      throw Error('async')
    },
  ]) {
    const { stats, draw, frame } = sample()
    draw(frame(reject))
    await ticks()
    draw()
    await ticks()
    assert.equal(stats.put, 0)
    assert.equal(stats.made, 1)
    assert(stats.native >= 1)
    assert.equal(stats.shown, stats.native)
  }
})
